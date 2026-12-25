# Caveats, assumptions, and follow-up work

This file records implementation details that are important when developing,
deploying, or extending the current rewrite. The product decisions in
[`rewrite_spec/`](rewrite_spec/README.md) remain the behavioral source of truth.

## Assumptions made

- PostgreSQL is an existing shared service. Sell Guy uses a dedicated database
  and database role; the role must be able to create and migrate objects in that
  database. The Helm chart does not install or manage PostgreSQL.
- Authentik is an external OIDC provider. Its issuer discovery endpoint must be
  reachable by the Rust API at startup, and the public client must allow
  authorization-code flow with PKCE and the exact deployed redirect URLs.
- The configured audience must appear in the access token's `aud` claim. It
  defaults to the OIDC client ID, which matches Authentik's default. A custom
  audience must be configured in the Authentik provider/token and set via
  `OIDC_AUDIENCE`; the browser also sends it as an `audience` authorization
  parameter.
- One operator/browser profile is expected at a time. Product data is global;
  cash balance and its ledger belong to one browser's IndexedDB.
- Product colors and ordering are shared catalog settings. "Earned today" is
  calculated from this browser's local ledger entries for the local calendar
  day; it includes sales, donations, cart reversals, and manual withdrawals,
  but ignores cash-balance setting entries. It is not a shared/server report.
- The production OCI image is built with Podman in this environment. The image
  uses the conventional `Dockerfile` filename but does not require the Docker
  engine.

## Material limitations

- **The external integrations were not tested end-to-end.** The OCI image was
  built with Podman and the migration was smoke-tested against a disposable
  PostgreSQL 16 container (including seed count, next ID, and preservation of a
  later product edit/disablement on migration rerun). It was not tested against
  the target shared PostgreSQL service or an Authentik tenant. Verify real
  credentials/grants, login/token claims, and deployed ingress/redirect values
  in staging.
- **Most database-backed behavior lacks integration-level coverage.**
  Tests cover invoice validation and identical-versus-conflicting payload
  comparison. PostgreSQL uniqueness and concurrent submissions still lack
  automated integration tests. The one-time seed was manually checked against
  PostgreSQL, but its preservation scenario should be added to an automated
  migration test. The current migration's `ON CONFLICT DO NOTHING` plus SQLx
  migration history is designed to seed only once.
- A targeted, ignored PostgreSQL test checks stale product-edit positions against
  a temporary table. Run it with a disposable database using
  `SELL_GUY_TEST_DATABASE_URL=... cargo test --manifest-path apps/api/Cargo.toml product_edit_rejects_a_stale_reordered_position -- --ignored`.
- **The app applies migrations at startup.** The runtime database role needs
  DDL rights. The chart defaults to one replica. Before scaling out, validate
  migration startup behavior with the chosen SQLx version, database proxy, and
  rollout strategy; keep schema changes backward-compatible across rolling
  releases.
- **Product catalog concurrency:** reorder and product-edit requests include
  observed catalog state and are rejected on conflict. Product edits also use a
  server revision, so an old configuration form cannot overwrite a newer name,
  price, color, or enabled state. Browsers running an older frontend must reload
  after an API upgrade before editing products; the new API requires the revision
  field.
- **The browser ledger is best-effort local audit data.** It is not tamper-proof,
  backed up, synchronized, or available from another browser/device. Clearing
  browser storage loses it. Server invoices remain in PostgreSQL, but there is
  intentionally no invoice history/report UI.
- **Session recovery depends on OIDC refresh-token support.** The app attempts
  silent refresh first. If it fails, the operator can explicitly confirm a full
  sign-in; unsaved cart state remains in browser storage during that redirect.
- **Offline operation requires the already-loaded page.** Catalog edits require
  a server connection; the catalog is not continuously synchronized. It is
  fetched on page load, reconnection and session refresh, and locally created
  products become available immediately. Offline refresh/PWA caching are
  intentionally absent.
- **Invoice attribution requires an email claim.** Uploads with a valid token
  but missing/blank `email` are rejected and remain queued. `email_verified` is
  deliberately not required; the upload token's email is the server-side
  attribution.
- **The app has no authorization roles.** Any valid authenticated operator can
  change the shared product catalog. This matches the specification's
  single-user/manual-provisioning assumption, but is not suitable if the app is
  later opened to a broader user population without adding access controls.

## Future cleanups

- Add PostgreSQL integration tests for applying the migration to a fresh
  database, rerunning migrations after catalog edits/disablements, generated ID
  advancement, invoice insert/retry/conflict behavior, and concurrent retries.
- Add a staging smoke-test checklist (or automated deployment test) for
  Authentik issuer/audience, PKCE callback/logout URLs, real JWT key rotation,
  and invoice upload attribution.
- Decide and document production invoice retention, database backup/restore, and
  local drawer-ledger recovery expectations. No retention or export workflow is
  currently implemented.
- Revisit automatic startup migrations if deployments become multi-replica or
  if the application database role should not retain DDL privileges; a separate
  migration job is a possible operational follow-up.
- Add production image scanning/signing and pin image references by digest in
  the ArgoCD-managed values. The chart intentionally leaves repository/tag and
  environment-specific URLs configurable.
- The Nix development shell is pinned by `flake.lock`; Renovate tracks its
  nixpkgs input and the pnpm source tag alongside the project package-manager
  version. It currently targets x86_64/aarch64 Linux and Apple Silicon macOS;
  the selected nixpkgs release no longer supports Intel macOS.

## Not included by design

No inventory, customer accounts, tax/VAT, payment-terminal/card processing,
cash-denomination accounting, receipt printing, PWA precaching, invoice
history/reporting, or cross-browser ledger synchronization is implemented.
