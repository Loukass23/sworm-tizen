# SwormHarbor

A self-hosted media platform built on a **thin client / thick server** model (KROMA-style architecture, Harbor-style UI). A lightweight Rust backend does all the heavy lifting (indexing, direct-play streaming, metadata, external stream providers) while a React client runs fluidly on low-power TV processors with full D-pad (spatial) navigation.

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

| Component | Path       | Stack                                                              |
| --------- | ---------- | ------------------------------------------------------------------ |
| Backend   | `backend/` | Rust, Axum, Tokio, Tower-HTTP, SQLite (`rusqlite`, WAL)            |
| Client    | `client/`  | React 19, Vite, TypeScript, Tailwind v4, custom spatial navigation |
| Modules   | `modules/` | shared ranking engine — `rank-wasm` (Rust rlib + WASM)             |

---

## Implemented features

**Storage & indexing**

- Embedded SQLite (WAL) with `libraries`, `series`, `media_items`, `playback_state`, `favorites`, `provider_settings`, `anime_cache`.
- Non-blocking directory scanner over `$SWORMHARBOR_MEDIA_ROOT/{Movies,Series,Anime}`, with a periodic re-scan acting as the filesystem watcher. Extracts title / year / resolution / episode numbering from filenames; optional `ffprobe` enrichment.

**Core API** (`/api/v1/*`)

- `GET /library` — paginated feeds with sorting/filtering (kind, series, progress, favorites, search).
- `GET /media/:id`, `GET /series/:id` — details + seasons/episodes + resume position.
- `POST /playback/progress`, `POST /media/:id/favorite`, `POST /media/:id/watched`, `POST /scan`.
- `GET /catalogs`, `GET /catalog/{type}/{id}`, `GET /catalog/{type}/{id}/meta` — Cinemeta catalog rows and series meta (episode list).
- `GET /catalog/search?q=` — free-text title search across movies and series (exact-title ranked).
- `POST /catalog/stream` — resolve a catalog item (by IMDb id) to a playable direct URL.
- `POST /streams/candidates` — the ranked candidate list for a target (powers the player's stream picker).
- `GET /providers` — configured stream sources (addon hosts + TorBox state) for the Settings room.
- `GET /tracking/status`, `POST /tracking/connect` / `poll` / `disconnect` — provider-agnostic tracker device-code OAuth. Tokens are stored server-side; the TV never sees them.
- `GET /tracking/watchlist`, `POST /tracking/watchlist/add` / `remove`, `POST /tracking/watched` — watchlist and watched-history sync (Simkl today, behind a `TrackingProvider` trait).
- `POST /catalog/watched`, `POST /catalog/favorite` — title-level watched / favorite flags for catalog items (keyed by IMDb id).
- `GET`/`PUT /settings` — synced client preferences (theme preset, key bindings); the self-hosted sync point every device pointing at the server shares.
- `POST /remote/room` + `GET /api/remote` (WebSocket) + `GET /remote` — companion phone remote: pairing room, host↔client command/snapshot relay, and the phone page.
- `GET /anime/browse`, `GET /anime/search?q=`, `GET /anime/{id}` — Jikan anime rails, search, and cached metadata.
- `GET /clientlog` — client-side error beacon, surfaced in the backend log (on-device diagnostics).
- `GET /media/*path` — hardened byte-range streaming (no buffering, CPU ≈ 0).

**Big Picture UI**

- Harbor-style room shell: a shared top dock (Home / Movies / Shows / Anime / Library / Search / Settings) rendered as the first row of every room's navigation grid, so the D-pad moves from the dock straight into the content. Each browse room has a cinematic hero backdrop.
- Catalog-first rooms: Popular / New / Featured rows for Movies and Series, sourced from Cinemeta and rendered as virtualized, transform-panned shelves.
- Detail views for movies and series with rating / runtime / genre chips, cast, and a Play action (movies open their detail instead of auto-playing).
- **Action menus:** hold the D-pad **OK**/**Enter** on any media card (catalog, search, library, anime) to open a Stremio-style context menu — Play/Resume, Details, Mark watched/unwatched, Add/remove watchlist, and Favorite/unfavorite. A **watched tick** and a favorite heart render on the card itself.
- Anime room: Jikan-backed browse rails (top airing / most popular / most favourited / top movies) plus the local anime library. Jikan items open an anime detail and resolve their stream by title through the provider pipeline; local items play directly.
- Settings room: read-only sources, the tracker connection (Simkl), a library rescan, the Harbor theme picker, the settings-sync status, and the phone-remote pairing code.
- Search screen with an on-screen keyboard (no IME needed); the Library room is scanner-backed.
- Custom index-based spatial navigation (measurement-free, rAF-batched) with memoized shelves/cards so a hero change never reconciles the grid.

**Harbor themes, sync & remote**

- Harbor's eleven theme presets ported verbatim (**Harbor**, Nord, Stremio, Crunchy, Royal, Dracula, Forest, Noir, Aurora, MinUI, Velvet) as twelve `--color-*` tokens plus the seven font pairings; switched live from Settings → Appearance.
- Self-hosted settings sync: the Rust backend is the sync point (`app_settings` table + `GET`/`PUT /api/v1/settings`), so themes and preferences follow every device on the server. A `localStorage` last-known-good cache covers offline boots.
- TV remote support: hardware media/colour keys on the Tizen panel (play-pause, stop, rewind/fast-forward, and colour shortcuts for streams/tracks/info/fullscreen), plus a companion phone remote (`/remote`) that relays D-pad, transport, and seek commands over a WebSocket pairing room.

**Decoupled player**

- `MediaSurface` exposes `play` / `pause` / `seek` / `setSource` via an imperative handle; the OSD is fully separate. Primary engine is HTML5 `<video>`; on Tizen it swaps to native `<object type="application/avplayer">`.
- Focusable OSD (Back / Play-Pause / Streams / Info / Audio + a scrub bar that owns Left/Right seeking); the stream-info overlay shows a WASM-computed "Compatibility" score.
- A **stream picker** (`StreamPicker.tsx`) ranks the backend's candidates with the shared WASM engine and switches the AVPlay source in place, resuming at the current position.

**Provider engine** (`backend/src/providers/`)

- `Provider` + `DebridProvider` traits, a Stremio addon-protocol consumer (AIOStreams-compatible), a TorBox debrid client, and a `Resolver` that fans out to addons concurrently and routes torrents → debrid → direct HTTPS URL.
- Candidate streams are ranked by the shared `swormharbor-rank-wasm` engine (Harbor's parse → trust → score → rank), so the server and the TV score releases identically.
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
SWORMHARBOR_MEDIA_ROOT=/path/to/media pnpm dev:server

# Terminal 2 — client dev server (Vite on :5173, proxies /api and /media)
pnpm dev:client
```

Open `http://localhost:5173`. Navigation is D-pad based: arrow keys move focus, `Enter` selects, `Esc`/`Backspace`/`GoBack` goes back — so it's fully operable with a keyboard in a desktop browser.

### Environment variables

| Variable                      | Default                 | Purpose                                                         |
| ----------------------------- | ----------------------- | --------------------------------------------------------------- |
| `SWORMHARBOR_BIND`            | `0.0.0.0:8080`          | Listen address                                                  |
| `SWORMHARBOR_MEDIA_ROOT`      | `/media`                | Library root (`Movies` / `Series` / `Anime` subfolders)         |
| `SWORMHARBOR_DB_PATH`         | `swormharbor.db`        | SQLite database path                                            |
| `SWORMHARBOR_CLIENT_DIST`     | `/app/public`           | Compiled Vite assets                                            |
| `SWORMHARBOR_PUBLIC_URL`      | `http://localhost:8080` | Public base URL for generated absolute links (Smart Hub)        |
| `SWORMHARBOR_RESCAN_INTERVAL` | `60`                    | Watcher re-scan interval (seconds)                              |
| `SWORMHARBOR_FFPROBE`         | _(off)_                 | `1` (use `ffprobe`), a path, or `0` to disable metadata probing |
| `RUST_LOG`                    | `info`                  | Log filter                                                      |
| `STREMIO_ADDONS`              | —                       | Comma-separated Stremio addon base URLs                         |
| `TORBOX_API_KEY`              | —                       | TorBox API key (also storable in `provider_settings`)           |
| `SIMKL_CLIENT_ID`             | —                       | Simkl OAuth client id; enables watchlist + scrobble sync        |
| `SWORMHARBOR_SERVER_IP`       | `127.0.0.1`             | (Tizen build) replaces `YOUR_SERVER_IP` in `config.xml`         |

---

## Building

```bash
pnpm build:server     # cargo build --release -> target/release/swormharbor-backend
pnpm build:client     # tsc + vite build -> client/dist
pnpm build:wasm       # compile modules/rank-wasm -> client/src/wasm/rank.wasm
pnpm lint:client      # eslint
```

The Rust backend serves `client/dist` over the same port, so a static build is a full deployment:

```bash
pnpm build:client
SWORMHARBOR_CLIENT_DIST=client/dist SWORMHARBOR_MEDIA_ROOT=/path/to/media pnpm dev:server
```

---

## Tizen packaging & debug

`client/tizen/` **is** the Tizen web project — it holds `config.xml`, `icon.png`,
`.tproject`, `tizen_web_project.yaml` **and** the built app (`index.html`,
`assets/`), so Tizen Studio / the VS Code extension see one complete project.
`config.xml` is generated from `client/tizen.config.template.xml` at build time
(it lives outside `client/tizen` so it is never packaged), and the signed `.wgt`
lands back in `client/tizen/`.

### Packaging

> Requires a Tizen SDK on `PATH` (Tizen Studio **or** the VS Code extension — the
> scripts pick one; see _Tizen SDK selection_), plus a **Samsung** signing
> profile (default **`SwormHarbor`**, override with `TIZEN_PROFILE` / `--profile`).
> `SWORMHARBOR_SERVER_IP` (or `client/.env`) is baked into `config.xml` and used
> as the API base the app talks to.

```bash
pnpm build:tizen      # tsc + `vite build --mode tizen` (injects $WEBAPIS/webapis/webapis.js)
                      # -> writes index.html/assets + config.xml into client/tizen

pnpm package:wgt      # build:tizen + signed `tizen package -t wgt -s SwormHarbor -- client/tizen`
                      # -> client/tizen/SwormHarbor.wgt
                      # override profile:  TIZEN_PROFILE=MyProfile pnpm package:wgt
                      # skip rebuild:      pnpm package:wgt --skip-build
```

> `pnpm build:client` (without `--mode tizen`) still produces the plain web build
> in `client/dist/`, which the Rust backend serves over HTTP.

`config.xml` already carries the deep-link privilege (`application.launch`), AVPlay privilege, and the Smart Hub `use.preview` metadata pointing at `http://YOUR_SERVER_IP:8080/api/v1/tizen/preview.json`.

### Tizen SDK selection

A machine often has **two** Tizen SDKs — Tizen Studio and the **VS Code Tizen
extension's** bundled SDK — and they keep **separate signing-profile stores**
(`C:\tizen-studio-data\profile\profiles.xml` vs
`…\.tizen-extension-platform\server\sdktools\sdk-data\profile\profiles.xml`).
A certificate created with one is invisible to the other, which is the usual
cause of "works in the IDE, fails from the CLI".

`package:wgt` and `deploy:tizen` resolve a **single** SDK through
`client/scripts/tizen-sdk.mjs`: the VS Code extension SDK is preferred when its
environment variables are present (`TIZEN_SDK_ROOT` / `TIZEN_TOOLS_PATH` /
`TIZEN_CLI_PATH`), otherwise Tizen Studio (`TIZEN_STUDIO`, default
`C:\tizen-studio`) is used. Both commands print which SDK they picked, so
signing and installing never disagree.

```bash
tizen security-profiles list   # prints the profiles.xml path it loaded
```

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

> **Note on Samsung signing**: Both physical Samsung TVs **and the Tizen emulator**
> require a **Samsung Certificate Profile** (a generic Tizen SDK cert is rejected
> with `Load archive info fail`), with the target's DUID registered in the
> distributor certificate.
>
> 1. In **Certificate Manager** (`C:\tizen-studio\tools\certificate-manager\certificate-manager.exe`), create a profile with type **Samsung > TV** and sign in with a Samsung Developer account. This project uses the profile name **`SwormHarbor`** (certs land in `%USERPROFILE%\SamsungCertificate\SwormHarbor\`).
> 2. Register every target's DUID in the Distributor Certificate — the physical TV's, and the emulator's (`sdb shell` reports it; e.g. `XTCJYJZXZBZVK`).
> 3. In **Device Manager** (`C:\tizen-studio\tools\device-manager\bin\device-manager.exe`), right-click the TV and select **Permit to install applications**.
> 4. Deploy: `pnpm deploy:tizen --target <device> --profile SwormHarbor`.
>
> List/verify profiles with `tizen security-profiles list`.
>
> **Troubleshooting `install failed[118, -4] … Load archive info fail`:** the
> device rejected the signature/install. A trivial hello-world app fails the same
> way, so it is always device-side:
>
> 1. **TV Developer Mode** must be ON with its **Host PC IP** set to the machine
>    running the deploy (`Apps` → `12345` → Developer mode → enter this PC's LAN
>    IP → OK → **restart the TV**).
> 2. **"Permit to install applications"** must be granted in Device Manager
>    (right-click the TV). This grant is **cleared when the TV restarts**, so
>    re-grant it _after_ any restart — including the Developer-Mode one above.
> 3. the target's **DUID must be in the distributor certificate the package was
>    signed with** — re-open the profile in Certificate Manager, re-add the DUIDs,
>    **Save** so `distributor.p12` is regenerated.
> 4. packaging and deploying used **different SDKs / profile stores** — see
>    _Tizen SDK selection_ above.

### Debug helper

The `YOUR_SERVER_IP` placeholder in `config.xml` is replaced at build time from `SWORMHARBOR_SERVER_IP` (falling back to `client/.env`), so you can point a packaged app (and its Smart Hub preview) at your dev backend:

```bash
SWORMHARBOR_SERVER_IP=192.168.178.89 pnpm package:wgt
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
- **Stage 3** is a minimal `debian:bookworm-slim` runtime with `ca-certificates`, `curl`, and `ffmpeg` (optional `SWORMHARBOR_FFPROBE=1`).

Single container, single port (`8080`). Volumes: `/srv/swormharbor/media` (read-only) and `/srv/swormharbor/data` (SQLite). Before starting, set `SWORMHARBOR_PUBLIC_URL` in `docker-compose.yaml` to your LAN IP (replace `<YOUR_LAN_IP>`).

```
docker compose restart swormharbor
```

---

## Testing

```bash
cargo test                     # backend: routes, streaming, scanner, providers, Tizen preview + WASM ranker
pnpm --filter swormharbor-client typecheck
pnpm --filter swormharbor-client lint
pnpm test:client               # client: Vitest + Testing Library (components + catalog routing)
```

Backend integration tests cover every route (including the Cinemeta catalog/search/stream endpoints and the client-log beacon), byte-range streaming + path-traversal protection, the scan/reconcile watcher, the Stremio→TorBox pipeline (mocked), and the Smart Hub preview schema. The WASM ranker crate has its own unit tests. The client suite (`client/vitest.config.ts`, jsdom) covers the artwork fallback, card badges, the movie-detail play/error flow, and the catalog → detail routing.
