# syntax=docker/dockerfile:1

# ---------------------------------------------------------------------------
# Stage 1 — Build the Vite client (static assets)
# ---------------------------------------------------------------------------
FROM node:22-alpine AS client-builder
RUN corepack enable
WORKDIR /app

# Manifests first so the dependency layer is cached independently of source.
COPY pnpm-workspace.yaml package.json pnpm-lock.yaml ./
COPY client/package.json ./client/package.json
RUN pnpm install --no-frozen-lockfile

COPY client ./client
RUN pnpm --filter swormharbor-client build

# ---------------------------------------------------------------------------
# Stage 2 — Build the Rust backend (release binary)
#
# Debian-based (`slim-bookworm`) so the `build-essential` C compiler is
# available for rusqlite's bundled SQLite. No system SQLite is required.
# ---------------------------------------------------------------------------
FROM rust:1-slim-bookworm AS backend-builder
WORKDIR /app

RUN apt-get update \
    && apt-get install -y --no-install-recommends pkg-config build-essential \
    && rm -rf /var/lib/apt/lists/*

COPY Cargo.toml Cargo.lock ./
COPY backend ./backend
# The backend links the shared `swormharbor-rank-wasm` rlib (a workspace member).
COPY modules ./modules
RUN cargo build --release --bin swormharbor-backend

# ---------------------------------------------------------------------------
# Stage 3 — Minimal runtime image
# ---------------------------------------------------------------------------
FROM debian:bookworm-slim AS runtime

# ca-certificates is required for TorBox / Stremio / Jikan HTTPS. ffmpeg ships
# ffprobe for optional metadata enrichment (SWORMHARBOR_FFPROBE=1) — drop it to slim
# the image if probing is never used.
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl ffmpeg \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY --from=backend-builder /app/target/release/swormharbor-backend /usr/local/bin/swormharbor-backend
COPY --from=client-builder /app/client/dist /app/public

ENV SWORMHARBOR_BIND=0.0.0.0:8080 \
    SWORMHARBOR_MEDIA_ROOT=/media \
    SWORMHARBOR_DB_PATH=/data/swormharbor.db \
    SWORMHARBOR_CLIENT_DIST=/app/public \
    RUST_LOG=info

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
    CMD curl -fsS http://127.0.0.1:8080/health || exit 1

ENTRYPOINT ["swormharbor-backend"]
