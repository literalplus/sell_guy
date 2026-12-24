FROM docker.io/library/node:26-alpine AS frontend-build
WORKDIR /workspace
RUN npm install --global corepack@0.37.0 \
    && corepack enable \
    && corepack prepare pnpm@12.30.1 --activate
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml nx.json tsconfig.base.json ./
COPY apps/web ./apps/web
RUN pnpm install --frozen-lockfile
RUN pnpm exec nx build web

FROM docker.io/lukemathwalker/cargo-chef:latest-rust-alpine AS chef
WORKDIR /workspace/apps/api
RUN apk add --no-cache build-base perl musl-dev

FROM chef AS planner
COPY apps/api/Cargo.toml apps/api/Cargo.lock ./
COPY apps/api/src ./src
COPY apps/api/migrations ./migrations
RUN cargo chef prepare --recipe-path recipe.json

FROM chef AS backend-build
COPY --from=planner /workspace/apps/api/recipe.json recipe.json
RUN cargo chef cook --release --recipe-path recipe.json
COPY apps/api/Cargo.toml apps/api/Cargo.lock ./
COPY apps/api/src ./src
COPY apps/api/migrations ./migrations
RUN cargo build --release --locked

FROM docker.io/library/alpine:3.25 AS runtime
RUN apk add --no-cache ca-certificates libgcc && addgroup -S app && adduser -S -G app app
WORKDIR /app
COPY --from=backend-build /workspace/apps/api/target/release/sell-guy-api /usr/local/bin/sell-guy-api
COPY --from=frontend-build /workspace/apps/web/dist /app/static
RUN chmod -R a+rX /app/static
ENV API_HOST=0.0.0.0 API_PORT=8080 STATIC_DIR=/app/static
EXPOSE 8080
USER app
ENTRYPOINT ["/usr/local/bin/sell-guy-api", "serve"]
