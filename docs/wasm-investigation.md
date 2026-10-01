# Tizen WebAssembly investigation

Findings from researching Samsung's Tizen WASM capabilities against SwormHarbor's
media pipeline, and how the WASM ranking engine fits the decoupled architecture.

## TL;DR / recommendation

- **Keep AVPlay as the player engine.** The native `webapis.avplay` path
  hardware-decodes H.264/H.265 over direct HTTPS byte-range streams — exactly
  what SwormHarbor needs. A WASM-based player would be a large regression in effort and
  reliability.
- **Standard WebAssembly runs on the target.** Tizen 9.0's web engine is
  Chromium M120, so a plain `wasm32-unknown-unknown` module loads and runs with
  **no Samsung Emscripten toolchain** and **no `wasm-bindgen` glue**.
- **The WASM module is the shared release-ranking engine** (no longer a spike):
  `modules/rank-wasm` ports Harbor's `harbor-core` (parse → trust → score → rank)
  and is consumed by *both* the Rust backend (as an rlib) and the browser.
- **The Samsung `Tizen WASM Player` API is not adopted.** It feeds *elementary*
  A/V packets to the hardware decoder and requires the app to demux containers
  itself (e.g. an FFmpeg/WASM pipeline). It only pays off for codecs AVPlay
  cannot hardware-decode (AV1, RTP/RTSP) — none of which are in SwormHarbor's path.

## What Tizen offers

| Capability | Applies to SwormHarbor? |
| --- | --- |
| Standard WebAssembly (Chromium M120) | **Yes** — on-device compute with no special SDK |
| `Tizen WASM Player` (elementary-stream API) | **No** — needs a WASM demux pipeline; redundant vs AVPlay |
| `Tizen Sockets Extension` (RTP/RTSP from WASM) | **No** — no live/low-latency use case |
| Samsung Emscripten SDK / `WebAssembly (C/C++)` project type | Only for the two features above |

Key references (Samsung Developer):

- Web engine versions: Tizen 9.0 (2025) = Chromium M120.
- `Tizen WASM Player` operates at Elementary Media Packet level; the app does the
  demuxing and hands encoded audio/video frames to the hardware decoder.
- `Tizen Sockets Extension` grants low-level socket access (RTP/RTSP streaming).

## The shared ranking engine (`modules/rank-wasm`)

`modules/rank-wasm` is a port of Harbor's `harbor-core`, split into modules:

- `parser.rs` — release-string parsing (resolution, codec, source, HDR, audio,
  languages, size, seeders, per-debrid cache flags, scam score).
- `trust.rs` — the scam/placeholder/size-stub/trailer trust gate.
- `scoring.rs` — corpus statistics, per-stream scoring, tier assignment, ranking.
- `types.rs` — the shared `Stream` / `ParsedStream` / `ScoredStream` types.

### One implementation, two consumers

- **Backend (native rlib):** `backend/src/providers/streams.rs` calls
  `swormharbor_rank_wasm::{parser, trust, scoring}` directly to rank stream candidates
  before debrid routing, and `backend/src/api/media.rs` uses the same parser for
  the info overlay's metadata. There is no second ranking implementation in the
  backend.
- **Client (wasm):** compiled to `wasm32-unknown-unknown` and loaded by
  `client/src/lib/streamScore.ts`, which exposes `rankStreams` / `parseStreams` /
  `applyTrust` / `computeCorpusStats` / `scoreStream`.

### ABI

To avoid a `wasm-bindgen` / `wasm-pack` toolchain (keeping the build a plain
`cargo build --target wasm32-unknown-unknown`), the module exposes a
dependency-free JSON ABI: the host writes a UTF-8 JSON request into exported
linear memory (`swormharbor_alloc`), calls an export, and reads a length-prefixed JSON
response. Response frame: `u32_le(payload_len) || {"ok":true,"value":…}`. The
host supplies the `env.swormharbor_now_ms` import (the module has no clock).

- Build: `pnpm build:wasm`
  (`cargo build --release --target wasm32-unknown-unknown -p swormharbor-rank-wasm`).
- Artifact: `client/src/wasm/rank.wasm` (bundled by Vite via `?url`).

### Where it is used on the client

- **Stream picker** (`client/src/components/player/StreamPicker.tsx`): the
  player's **Streams** panel fetches the backend's ranked candidates
  (`POST /api/v1/streams/candidates`) and re-ranks them on-device for
  tier/quality display; selecting a row switches the AVPlay source in place,
  resuming at the current position.
- **Info overlay** (`client/src/components/player/PlayerInfoOverlay.tsx`): shows
  a **"Compatibility"** row derived from the trust gate (a rejected release shows
  "Incompatible"; otherwise the score).

## Possible future work (only if a need appears)

1. **AV1 / unsupported-codec fallback** — the one place `Tizen WASM Player` (or a
   software decoder) would matter. High effort: FFmpeg.wasm demux + decode on a
   low-power TV, and it needs the Samsung Emscripten SDK. Not recommended until a
   concrete codec gap is observed.
2. **`wasm-opt` size pass** — the module is ~1.4 MB (regex + unicode tables from
   the parser). Strip/optimise if the bundle budget ever tightens.
