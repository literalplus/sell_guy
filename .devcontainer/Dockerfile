FROM mcr.microsoft.com/devcontainers/typescript-node:5-26-bookworm

USER root
RUN apt-get update \
    && apt-get install -y --no-install-recommends build-essential pkg-config libssl-dev postgresql-client ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && npm uninstall --global pnpm \
    && npm install --global --allow-scripts=pnpm pnpm@12.30.1

USER node
