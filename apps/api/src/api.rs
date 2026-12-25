use axum::{
    Extension, Json,
    extract::{Path, State},
    http::StatusCode,
    response::IntoResponse,
};
use chrono::{DateTime, Utc};
use serde_json::Value;
use sqlx::FromRow;
use uuid::Uuid;

use crate::{
    AppState,
    auth::AuthenticatedUser,
    domain::{
        InvoiceResponse, InvoiceSnapshot, Product, ProductInput, ProductOrderInput,
        ProductPosition, ProductUpdate, idempotency_payload_matches, validate_product,
        validate_product_order, validate_snapshot,
    },
    error::ApiError,
};

pub async fn health() -> &'static str {
    "ok"
}

pub async fn runtime_config(State(state): State<AppState>) -> Json<crate::config::RuntimeConfig> {
    Json(state.config.runtime.clone())
}

pub async fn list_products(State(state): State<AppState>) -> Result<Json<Vec<Product>>, ApiError> {
    let products = sqlx::query_as::<_, Product>(
        "SELECT id, name, display_name, price_cents, position, color, enabled, revision FROM products ORDER BY position, id"
    ).fetch_all(&state.pool).await?;
    Ok(Json(products))
}

pub async fn create_product(
    State(state): State<AppState>,
    Json(input): Json<ProductInput>,
) -> Result<impl IntoResponse, ApiError> {
    validate_product(&input).map_err(ApiError::BadRequest)?;
    let product = sqlx::query_as::<_, Product>(
        "INSERT INTO products (name, display_name, price_cents, position, color, enabled) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id, name, display_name, price_cents, position, color, enabled, revision"
    ).bind(input.name.trim()).bind(input.display_name).bind(input.price_cents).bind(input.position).bind(input.color).bind(input.enabled)
        .fetch_one(&state.pool).await?;
    Ok((StatusCode::CREATED, Json(product)))
}

pub async fn update_product(
    State(state): State<AppState>,
    Path(id): Path<i32>,
    Json(update): Json<ProductUpdate>,
) -> Result<Json<Product>, ApiError> {
    let input = update.product;
    validate_product(&input).map_err(ApiError::BadRequest)?;
    if update.expected_position < 0 {
        return Err(ApiError::BadRequest(
            "expected position cannot be negative".into(),
        ));
    }
    if update.expected_revision < 0 {
        return Err(ApiError::BadRequest(
            "expected revision cannot be negative".into(),
        ));
    }
    let product = sqlx::query_as::<_, Product>(
        "UPDATE products SET name = $2, display_name = $3, price_cents = $4, position = $5, color = $6, enabled = $7, revision = revision + 1 WHERE id = $1 AND position = $8 AND revision = $9 RETURNING id, name, display_name, price_cents, position, color, enabled, revision"
    ).bind(id).bind(input.name.trim()).bind(input.display_name).bind(input.price_cents).bind(input.position).bind(input.color).bind(input.enabled).bind(update.expected_position).bind(update.expected_revision)
        .fetch_optional(&state.pool).await?;
    let Some(product) = product else {
        let exists: bool =
            sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM products WHERE id = $1)")
                .bind(id)
                .fetch_one(&state.pool)
                .await?;
        return Err(if exists {
            ApiError::Conflict(
                "product changed elsewhere; cancel this edit and reopen it to review current values"
                    .into(),
            )
        } else {
            ApiError::NotFound
        });
    };
    Ok(Json(product))
}

pub async fn reorder_products(
    State(state): State<AppState>,
    Json(input): Json<ProductOrderInput>,
) -> Result<StatusCode, ApiError> {
    let mut tx = state.pool.begin().await?;
    // Prevent catalog inserts and edits between the comparison and the updates.
    sqlx::query("LOCK TABLE products IN SHARE ROW EXCLUSIVE MODE")
        .execute(&mut *tx)
        .await?;
    let current = sqlx::query_as::<_, ProductPosition>("SELECT id, position FROM products")
        .fetch_all(&mut *tx)
        .await?;
    validate_product_order(&input, &current)?;
    for (position, id) in input.ordered_ids.iter().enumerate() {
        let result =
            sqlx::query("UPDATE products SET position = $2, updated_at = now() WHERE id = $1")
                .bind(id)
                .bind(position as i32)
                .execute(&mut *tx)
                .await?;
        if result.rows_affected() != 1 {
            return Err(ApiError::BadRequest(
                "product order contains an unknown product ID".into(),
            ));
        }
    }
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(FromRow)]
struct InvoiceRow {
    invoice_id: Uuid,
    received_at: DateTime<Utc>,
    payload: Value,
}

pub async fn submit_invoice(
    State(state): State<AppState>,
    Extension(user): Extension<AuthenticatedUser>,
    Json(snapshot): Json<InvoiceSnapshot>,
) -> Result<impl IntoResponse, ApiError> {
    let email = user
        .email
        .filter(|email| !email.trim().is_empty())
        .ok_or_else(|| {
            ApiError::BadRequest(
                "token must contain a usable email claim to upload invoices".into(),
            )
        })?;
    validate_snapshot(&snapshot).map_err(ApiError::BadRequest)?;
    let payload = serde_json::to_value(&snapshot).map_err(|e| ApiError::Unexpected(e.into()))?;
    let mut data = payload.clone();
    data.as_object_mut()
        .ok_or_else(|| ApiError::BadRequest("invoice payload must be an object".into()))?
        .insert("uploaded_by_email".into(), Value::String(email));

    let inserted = sqlx::query_as::<_, (Uuid, DateTime<Utc>)>(
        "INSERT INTO invoices (cart_uuid, total_cents, data, client_payload) VALUES ($1, $2, $3, $4) ON CONFLICT (cart_uuid) DO NOTHING RETURNING invoice_id, received_at"
    ).bind(snapshot.cart_uuid).bind(snapshot.chargeable_total_cents).bind(data).bind(&payload)
        .fetch_optional(&state.pool).await?;
    if let Some((invoice_id, received_at)) = inserted {
        return Ok((
            StatusCode::CREATED,
            Json(InvoiceResponse {
                invoice_id,
                received_at,
                created: true,
            }),
        ));
    }

    let existing = sqlx::query_as::<_, InvoiceRow>(
        "SELECT invoice_id, received_at, client_payload AS payload FROM invoices WHERE cart_uuid = $1"
    ).bind(snapshot.cart_uuid).fetch_optional(&state.pool).await?.ok_or_else(|| ApiError::Conflict("invoice was concurrently changed; retry with the same snapshot".into()))?;
    if !idempotency_payload_matches(&existing.payload, &payload) {
        return Err(ApiError::Conflict(
            "cart UUID has already been used with a different invoice snapshot".into(),
        ));
    }
    Ok((
        StatusCode::OK,
        Json(InvoiceResponse {
            invoice_id: existing.invoice_id,
            received_at: existing.received_at,
            created: false,
        }),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;

    #[tokio::test]
    #[ignore = "requires SELL_GUY_TEST_DATABASE_URL pointing to a disposable PostgreSQL database"]
    async fn product_edit_rejects_stale_position_and_revision() {
        let url = std::env::var("SELL_GUY_TEST_DATABASE_URL").expect("test database URL required");
        let pool = sqlx::postgres::PgPoolOptions::new()
            .max_connections(1)
            .connect(&url)
            .await
            .unwrap();
        sqlx::query(
            "CREATE TEMP TABLE products (id integer PRIMARY KEY, name text NOT NULL, display_name text, price_cents bigint NOT NULL, position integer NOT NULL, color text NOT NULL, enabled boolean NOT NULL, revision bigint NOT NULL DEFAULT 0)",
        )
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query("INSERT INTO products (id, name, display_name, price_cents, position, color, enabled) VALUES (1, 'Tea', NULL, 100, 3, 'olive', true)")
            .execute(&pool)
            .await
            .unwrap();
        let runtime = crate::config::RuntimeConfig {
            issuer: String::new(),
            client_id: String::new(),
            audience: String::new(),
            scope: String::new(),
            redirect_uri: String::new(),
            post_logout_redirect_uri: String::new(),
        };
        let state = AppState {
            pool: pool.clone(),
            config: Arc::new(crate::config::AppConfig {
                api_host: String::new(),
                api_port: 0,
                static_dir: String::new(),
                oidc_issuer: String::new(),
                oidc_audience: String::new(),
                runtime,
            }),
            http: reqwest::Client::new(),
            jwks: Arc::new(tokio::sync::RwLock::new(crate::JwksCache {
                keys: serde_json::from_str(r#"{"keys":[]}"#).unwrap(),
                fetched_at: std::time::Instant::now(),
            })),
            jwks_uri: Arc::new(String::new()),
            jwks_refresh: Arc::new(tokio::sync::Mutex::new(None)),
        };
        let update = |expected_position, expected_revision, position| ProductUpdate {
            product: ProductInput {
                name: "Edited".into(),
                display_name: None,
                price_cents: 200,
                position,
                color: "olive".into(),
                enabled: true,
            },
            expected_position,
            expected_revision,
        };
        assert!(matches!(
            update_product(State(state.clone()), Path(1), Json(update(0, 0, 0))).await,
            Err(ApiError::Conflict(_))
        ));
        let unchanged: (String, i32) =
            sqlx::query_as("SELECT name, position FROM products WHERE id = 1")
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(unchanged, ("Tea".into(), 3));
        let Json(updated) = update_product(State(state.clone()), Path(1), Json(update(3, 0, 3)))
            .await
            .unwrap();
        assert_eq!((updated.name.as_str(), updated.position), ("Edited", 3));
        assert_eq!(updated.revision, 1);
        assert!(matches!(
            update_product(State(state.clone()), Path(1), Json(update(3, 0, 3))).await,
            Err(ApiError::Conflict(_))
        ));
        assert!(matches!(
            update_product(State(state), Path(2), Json(update(0, 0, 0))).await,
            Err(ApiError::NotFound)
        ));
    }
}
