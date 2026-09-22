# syntax=docker/dockerfile:1

# ---------------------------------------------------------------------------
# Stage 1 — Build the Vite client (static assets)
# ---------------------------------------------------------------------------
FROM node:22-alpine AS client-builder
RUN corepack enable
WORKDIR /app

# Manifests first so the dependency layer is cached independently of source.
COPY pnpm-workspace.yaml package.json ./
COPY client/package.json ./client/package.json
RUN pnpm install --no-frozen-lockfile

COPY client ./client
RUN pnpm --filter sworm-client build

# ---------------------------------------------------------------------------
# Stage 2 — Build the Rust backend (release binary)
# ---------------------------------------------------------------------------
FROM rust:1-slim-bookworm AS backend-builder
WORKDIR /app

RUN apt-get update \
    && apt-get install -y --no-install-recommends pkg-config build-essential \
    && rm -rf /var/lib/apt/lists/*

COPY Cargo.toml ./
COPY backend ./backend
RUN cargo build --release

# ---------------------------------------------------------------------------
# Stage 3 — Minimal runtime image
# ---------------------------------------------------------------------------
FROM debian:bookworm-slim AS runtime

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY --from=backend-builder /app/target/release/sworm-backend /usr/local/bin/sworm-backend
COPY --from=client-builder /app/client/dist /app/client/dist

ENV SWORM_MEDIA_ROOT=/data/media \
    SWORM_CLIENT_DIST=/app/client/dist \
    SWORM_BIND=0.0.0.0:8080 \
    RUST_LOG=info

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
    CMD curl -fsS http://127.0.0.1:8080/health || exit 1

CMD ["sworm-backend"]
