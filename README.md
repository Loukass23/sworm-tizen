# Sworm

A self-hosted media platform built on a **thin client / thick server** model (KROMA-style architecture, Harbor-style UI). A lightweight Rust backend does all the heavy lifting (indexing, direct-play streaming, metadata, debrid providers) while a React client runs fluidly on low-power TV processors with full D-pad (spatial) navigation.

- **Zero transcoding** — media is delivered over HTTP byte-range requests (RFC 9110) and hardware-decoded by the client.
- **Single-port deployment** — the Rust server serves the API, raw media streams, _and_ the React web UI on one port.

---

## Architecture

```
┌────────────────────────────┐        ┌─────────────────────────────────────┐
│  Client  (React 19 / Vite) │  HTTP  │  Backend  (Rust / Axum / SQLite)     │
│  - Catalog-first dashboard │ ─────▶ │  - Library index + scanner           │
│  - Spatial navigation      │        │  - Byte-range media streaming        │
│  - Search + series picker  │        │  - Cinemeta catalogs + search        │
│  - MediaSurface player     │        │  - Provider engine (Stremio/TorBox)  │
│  - Tizen AVPlay / deep-link│        │  - Anime metadata (Jikan) + cache    │
└────────────────────────────┘        │  - Smart Hub preview generator       │
                                      └─────────────────────────────────────┘
```

| Component | Path                  | Stack                                                               |
| --------- | --------------------- | ------------------------------------------------------------------- |
| Backend   | `backend/`            | Rust, Axum, Tokio, Tower-HTTP, SQLite (`rusqlite`, WAL)             |
| Client    | `client/`             | React 19, Vite, TypeScript, Tailwind v4, custom spatial navigation |
| Modules   | `modules/`            | shared ranking engine — `rank-wasm` (Rust rlib + WASM)             |

---

## Implemented features

**Storage & indexing**

- Embedded SQLite (WAL) with `libraries`, `series`, `media_items`, `playback_state`, `favorites`, `provider_settings`, `anime_cache`.
- Non-blocking directory scanner over `$SWORM_MEDIA_ROOT/{Movies,Series,Anime}`, with a periodic re-scan acting as the filesystem watcher. Extracts title / year / resolution / episode numbering from filenames; optional `ffprobe` enrichment.

**Core API** (`/api/v1/*`)

- `GET /library` — paginated feeds with sorting/filtering (kind, series, progress, favorites, search).
- `GET /media/:id`, `GET /series/:id` — details + seasons/episodes + resume position.
- `POST /playback/progress`, `POST /media/:id/favorite`, `POST /scan`.
- `GET /catalogs`, `GET /catalog/{type}/{id}`, `GET /catalog/{type}/{id}/meta` — Cinemeta catalog rows and series meta (episode list).
- `GET /catalog/search?q=` — free-text title search across movies and series (exact-title ranked).
- `POST /catalog/stream` — resolve a catalog item (by IMDb id) to a playable direct URL.
- `POST /streams/candidates` — the ranked candidate list for a target (powers the player's stream picker).
- `GET /providers` — configured stream sources (addon hosts + TorBox state) for the Settings room.
- `GET /anime/browse`, `GET /anime/search?q=`, `GET /anime/{id}` — Jikan anime rails, search, and cached metadata.
- `GET /clientlog` — client-side error beacon, surfaced in the backend log (on-device diagnostics).
- `GET /media/*path` — hardened byte-range streaming (no buffering, CPU ≈ 0).

**Big Picture UI**

- Harbor-style room shell: a shared top dock (Home / Movies / Shows / Anime / Library / Search / Settings) rendered as the first row of every room's navigation grid, so the D-pad moves from the dock straight into the content. Each browse room has a cinematic hero backdrop.
- Catalog-first rooms: Popular / New / Featured rows for Movies and Series, sourced from Cinemeta and rendered as virtualized, transform-panned shelves.
- Detail views for movies and series with rating / runtime / genre chips, cast, and a Play action (movies open their detail instead of auto-playing).
- Anime room: Jikan-backed browse rails (top airing / most popular / most favourited / top movies) plus the local anime library. Jikan items open an anime detail and resolve their stream by title through the provider pipeline; local items play directly.
- Settings room: read-only sources, Simkl tracking connection, and a library rescan.
- Search screen with an on-screen keyboard (no IME needed); the Library room is scanner-backed.
- Custom index-based spatial navigation (measurement-free, rAF-batched) with memoized shelves/cards so a hero change never reconciles the grid.

**Decoupled player**

- `MediaSurface` exposes `play` / `pause` / `seek` / `setSource` via an imperative handle; the OSD is fully separate. Primary engine is HTML5 `<video>`; on Tizen it swaps to native `<object type="application/avplayer">`.
- Focusable OSD (Back / Play-Pause / Streams / Info / Audio + a scrub bar that owns Left/Right seeking); the stream-info overlay shows a WASM-computed "Compatibility" score.
- A **stream picker** (`StreamPicker.tsx`) ranks the backend's candidates with the shared WASM engine and switches the AVPlay source in place, resuming at the current position.

**Provider engine** (`backend/src/providers/`)

- `Provider` + `DebridProvider` traits, a Stremio addon-protocol consumer (AIOStreams-compatible), a TorBox debrid client, and a `Resolver` that fans out to addons concurrently and routes torrents → debrid → direct HTTPS URL.
- Candidate streams are ranked by the shared `sworm-rank-wasm` engine (Harbor's parse → trust → score → rank), so the server and the TV score releases identically.
- A **TV-playability guard** drops releases this panel can't decode or stream (DTS/TrueHD, remux, > 25 GB) before debrid routing; the shared engine still orders the survivors.
- Cinemeta is the default metadata addon and drives dashboard catalogs and free-text search; addons' own declared catalogs are merged into the dashboard.
- Anime metadata resolver (Jikan) with absolute↔season episode normalization and SQLite caching.

**WebAssembly ranking engine**

- `modules/rank-wasm` — a port of Harbor's `harbor-core` (parse → trust → score → rank) with a dependency-free JSON ABI. It is consumed **twice**: natively by the backend (as an rlib) and in the browser via `client/src/lib/streamScore.ts` (`rankStreams` / `parseStreams` / `applyTrust` / …). Powers the stream picker's tier/quality ordering and the info overlay's "Compatibility" row. See `docs/wasm-investigation.md`.

**Tizen / Smart Hub**

- `POST`-free deep linking: AppControl `PAYLOAD` ingestion mounts the player directly.
- `GET /api/v1/tizen/preview.json` (Samsung Smart Hub preview schema) + `GET /api/v1/media/:id/poster`.
- Native `webapis.avplay` lifecycle + `webapis.js` injection for TV builds.

**Deployment**

- Multi-stage Dockerfile + `docker-compose.yaml` (single container, port 8080).

---

## Prerequisites

- **Node.js ≥ 22** and **pnpm** (`corepack enable` recommended; pinned to `pnpm@10.22.0`).
- **Rust** (stable; `cargo` + a C compiler for bundled SQLite).
- **Tizen Studio** (with `tizen` CLI + a signing profile) — only for TV packaging.
- **WebAssembly** — optional; only needed to rebuild the `rank-wasm` engine: `rustup target add wasm32-unknown-unknown` (no `wasm-bindgen` toolchain required).

---

## Local development

```bash
# Terminal 1 — backend (serves API + streams + SPA on :8080)
pnpm dev:server
# with a media tree:
SWORM_MEDIA_ROOT=/path/to/media pnpm dev:server

# Terminal 2 — client dev server (Vite on :5173, proxies /api and /media)
pnpm dev:client
```

Open `http://localhost:5173`. Navigation is D-pad based: arrow keys move focus, `Enter` selects, `Esc`/`Backspace`/`GoBack` goes back — so it's fully operable with a keyboard in a desktop browser.

### Environment variables

| Variable                | Default                 | Purpose                                                         |
| ----------------------- | ----------------------- | --------------------------------------------------------------- |
| `SWORM_BIND`            | `0.0.0.0:8080`          | Listen address                                                  |
| `SWORM_MEDIA_ROOT`      | `/media`                | Library root (`Movies` / `Series` / `Anime` subfolders)         |
| `SWORM_DB_PATH`         | `sworm.db`              | SQLite database path                                            |
| `SWORM_CLIENT_DIST`     | `/app/public`           | Compiled Vite assets                                            |
| `SWORM_PUBLIC_URL`      | `http://localhost:8080` | Public base URL for generated absolute links (Smart Hub)        |
| `SWORM_RESCAN_INTERVAL` | `60`                    | Watcher re-scan interval (seconds)                              |
| `SWORM_FFPROBE`         | _(off)_                 | `1` (use `ffprobe`), a path, or `0` to disable metadata probing |
| `RUST_LOG`              | `info`                  | Log filter                                                      |
| `STREMIO_ADDONS`        | —                       | Comma-separated Stremio addon base URLs                         |
| `TORBOX_API_KEY`        | —                       | TorBox API key (also storable in `provider_settings`)           |
| `SWORM_SERVER_IP`       | `127.0.0.1`             | (Tizen build) replaces `YOUR_SERVER_IP` in `config.xml`         |

---

## Building

```bash
pnpm build:server     # cargo build --release -> target/release/sworm-backend
pnpm build:client     # tsc + vite build -> client/dist
pnpm build:wasm       # compile modules/rank-wasm -> client/src/wasm/rank.wasm
pnpm lint:client      # eslint
```

The Rust backend serves `client/dist` over the same port, so a static build is a full deployment:

```bash
pnpm build:client
SWORM_CLIENT_DIST=client/dist SWORM_MEDIA_ROOT=/path/to/media pnpm dev:server
```

---

## Tizen packaging & debug

### Packaging

> Requires Tizen Studio and the `tizen` CLI on `PATH`, plus a **Samsung** signing
> profile (see the note below). `SWORM_SERVER_IP` (or `client/.env`) sets the
> Smart Hub preview URL baked into `config.xml`.

```bash
pnpm build:tizen      # tsc + `vite build --mode tizen` (injects $WEBAPIS/webapis/webapis.js)
                      # then copies config.xml / project metadata into client/dist

pnpm package:wgt      # build:tizen + sync + signed `tizen package -t wgt -s sworm -- ./dist`
                      # override profile:  TIZEN_PROFILE=MyProfile pnpm package:wgt
                      # skip rebuild:      pnpm package:wgt --skip-build
```

`config.xml` already carries the deep-link privilege (`application.launch`), AVPlay privilege, and the Smart Hub `use.preview` metadata pointing at `http://YOUR_SERVER_IP:8080/api/v1/tizen/preview.json`.

### Deploying to TV / Emulator

Automated one-command deploy (builds, packages, installs to device, and launches):

```bash
# Auto-detects connected TV or running emulator
pnpm deploy:tizen

# Specify a target device explicitly (IP:port or serial)
pnpm deploy:tizen --target 192.168.178.26:26101

# Deploy with a specific Samsung signing profile
pnpm deploy:tizen --profile MySamsungProfile

# Fast redeploy without rebuilding if .wgt is already built
pnpm deploy:tizen --skip-build --skip-package

# Launch, reinstall, or follow device logs
pnpm launch:tizen
pnpm reinstall:tizen
pnpm deploy:tizen --logs
```

> **Note on Physical Samsung TVs**: Physical TVs require a Samsung Certificate Profile (not a generic Tizen SDK cert) and the TV's DUID registered in the distributor certificate.
> 1. In **Certificate Manager** (`C:\tizen-studio\tools\certificate-manager\certificate-manager.exe`), create a profile with type **Samsung > TV** and sign in with a Samsung Developer account.
> 2. Add your TV's DUID to the Distributor Certificate.
> 3. In **Device Manager** (`C:\tizen-studio\tools\device-manager\bin\device-manager.exe`), right-click the TV and select **Permit to install applications**.
> 4. Deploy: `pnpm deploy:tizen --profile <YourSamsungProfileName>`.

### Debug helper

The `YOUR_SERVER_IP` placeholder in `config.xml` is replaced at build time from `SWORM_SERVER_IP` (falling back to `client/.env`), so you can point a packaged app (and its Smart Hub preview) at your dev backend:

```bash
SWORM_SERVER_IP=192.168.1.50 pnpm package:wgt
```

For rapid iteration without packaging:

1. `pnpm dev:client` (Vite serves on your LAN at `http://<your-lan-ip>:5173`, with `/api` + `/media` proxied to `:8080`).
2. Open that URL in the **Tizen Web Simulator** (or a TV browser).
3. Use the simulator's **Web Inspector** (devtools) to debug JS, and drive the UI with arrow keys / `Enter` / `Esc`.

The app is fully keyboard-navigable in a desktop browser, so most TV bugs can be reproduced and fixed without a device.

---

## Docker

```bash
docker compose up --build
```

- **Stage 1** builds the Vite client (`node:22-alpine`).
- **Stage 2** builds the Rust release binary (`rust:1-slim-bookworm` + `build-essential` for bundled SQLite).
- **Stage 3** is a minimal `debian:bookworm-slim` runtime with `ca-certificates`, `curl`, and `ffmpeg` (optional `SWORM_FFPROBE=1`).

Single container, single port (`8080`). Volumes: `/srv/sworm/media` (read-only) and `/srv/sworm/data` (SQLite). Before starting, set `SWORM_PUBLIC_URL` in `docker-compose.yaml` to your LAN IP (replace `<YOUR_LAN_IP>`).

```
docker compose restart sworm
```

---

## Testing

```bash
cargo test                     # backend: routes, streaming, scanner, providers, Tizen preview + WASM ranker
pnpm --filter sworm-client typecheck
pnpm --filter sworm-client lint
pnpm test:client               # client: Vitest + Testing Library (components + catalog routing)
```

Backend integration tests cover every route (including the Cinemeta catalog/search/stream endpoints and the client-log beacon), byte-range streaming + path-traversal protection, the scan/reconcile watcher, the Stremio→TorBox pipeline (mocked), and the Smart Hub preview schema. The WASM ranker crate has its own unit tests. The client suite (`client/vitest.config.ts`, jsdom) covers the artwork fallback, card badges, the movie-detail play/error flow, and the catalog → detail routing.
