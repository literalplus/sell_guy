# sell_guy

A small, offline-tolerant point-of-sale application. The Nx workspace contains a
React frontend and Rust API; the API serves the compiled frontend in production.

![screenshot](ipad.png)

![coin thing](received.png)

## Requirements

- Node.js 26 and pnpm 12.30.1
- Rust stable (the backend uses SQLx)
- PostgreSQL 15+; use a dedicated database and user on your shared instance
- Podman for local OCI images/containers (Docker-compatible commands are not assumed)

## Development

### Devcontainer (PostgreSQL included)

1. Copy `.env.example` to `.env` and enter the Authentik issuer, client ID, and
   audience. The devcontainer starts a PostgreSQL 19 container with a local-only
   development role/database and applies migrations after creating the workspace.

2. Open the repository in VS Code and choose **Reopen in Container**. The
   workspace exposes the Vite app at `http://localhost:4200` and API at
   `http://localhost:8080`; the PostgreSQL container is also published at
   `localhost:5433` for host-side tools.

   PostgreSQL major versions use separate local volumes. The current v19
   devcontainer uses `sell-guy-postgres-v19`; an existing v18 volume is left
   untouched. To retain v18 development data, dump it with PostgreSQL 18 tools
   and restore it into v19 rather than reusing the old data directory.

3. Start the backend in the devcontainer: `npm run dev` - Important: Use the frontend (4200) instead of backend for local development, e.g. the login and live reloading won't work on 8080

The devcontainer uses the Podman-compatible Compose setup in
`.devcontainer/compose.yaml`; workspace settings select `podman` and
`podman-compose` for the Dev Containers extension. On a systemd user session,
the Podman API socket can be started with
`systemctl --user enable --now podman.socket`. Make sure the Authentik issuer in
`.env` is reachable from inside the workspace container. Launch VS Code from a
Nix development shell (`nix --extra-experimental-features 'nix-command flakes' develop`)
so the extension can find `podman-compose`, or install that provider on the host.

### Local shell

Enter the pinned toolchain with `nix --extra-experimental-features 'nix-command flakes' develop`.
It provides Node.js, pnpm 12.30.1, Rust, PostgreSQL tools, Podman/Podman Compose,
and Kubernetes Helm.
The Nix shell, v5 devcontainer, and Docker image's frontend build stage use
Node.js 26, matching `@types/node`.
For a local development database (skip this when using the shared instance),
start PostgreSQL with:

```sh
podman run --name sell-guy-postgres \
  -e POSTGRES_DB=sell_guy -e POSTGRES_USER=sell_guy -e POSTGRES_PASSWORD=change-me \
  -p 5432:5432 -d docker.io/library/postgres:16-alpine
```

Then run:

```sh
pnpm install
pnpm db:migrate
pnpm dev
```

### Manual setup

1. Create a database and user, then set `DATABASE_URL` to that database's
   connection string. For example:

   ```sh
   export DATABASE_URL='postgres://sell_guy:change-me@localhost:5432/sell_guy'
   ```

2. Copy `.env.example` to `.env` and fill in the Authentik OIDC issuer, client
   ID, audience, and local redirect URLs. The frontend uses authorization code
   with PKCE; the API discovers the issuer's JWKS and validates bearer tokens.

3. Install dependencies and run migrations plus the app:

   ```sh
   pnpm install
   pnpm db:migrate
   pnpm dev
   ```

   The frontend is available at <http://localhost:4200>; Vite proxies `/api` to
   the Rust service on port 8080. `pnpm dev` runs the migration before starting
   the API and frontend. `pnpm db:migrate` can also be run independently.

## Checks

```sh
pnpm test
pnpm lint
cargo test --manifest-path apps/api/Cargo.toml
```

## Deployment

Build the Alpine image with `podman build -t registry.lit.plus/sell-guy:latest .`. The Helm chart
under `deploy/helm/sell-guy` deploys only the application and connects to an
existing PostgreSQL database. Supply its dedicated database URL (preferably
through a Kubernetes Secret), OIDC settings, image, ingress, and public URLs in
the chart values managed by ArgoCD. Database migrations run at application
startup; SQLx tracks applied migrations and the catalog seed does not overwrite
operator edits.

The GitHub Actions workflow builds and pushes `linux/arm64` images to Zot for
pushes to `main` and pull requests from branches in this repository (fork pull
requests are skipped). The Kaniko job builds directly from the triggering Git
ref, so it does not need a checkout action in the runner container. Configure
the repository Actions secrets
`ZOT_USERNAME` and `ZOT_PASSWORD` with an account allowed to publish images.
Main builds publish `latest`, `main`, and a commit-SHA tag; pull requests
publish `pr-<number>` and a commit-SHA tag. Kaniko stores its layer cache,
including the Rust dependency layer, in `registry.lit.plus/sell-guy-cache`.
For manual multi-architecture publishing, use `./push.sh`.

See [docs/configuration.md](docs/configuration.md) for runtime configuration,
migration, and deployment details. See [CAVEATS.md](CAVEATS.md) for current
assumptions, limitations, and follow-up work. The full product behavior and
acceptance criteria are in [`rewrite_spec/`](rewrite_spec/README.md).
