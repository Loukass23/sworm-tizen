# Tizen WebAssembly investigation

Findings from researching Samsung's Tizen WASM capabilities against Sworm's
current media pipeline, plus the spike that was built to validate the direction.

## TL;DR / recommendation

- **Keep AVPlay as the player engine.** The existing native `webapis.avplay` path
  already hardware-decodes H.264/H.265 over direct HTTPS byte-range streams, which
  is exactly what Sworm needs. Moving to a WASM-based player would be a large
  regression in effort and reliability.
- **Standard WebAssembly is available and useful for cheap on-device compute** —
  Tizen 9.0's web engine is Chromium M120, so a plain `wasm32-unknown-unknown`
  module loads and runs with **no Samsung Emscripten toolchain**. This is what the
  spike (`modules/rank-wasm`) demonstrates.
- **The Samsung `Tizen WASM Player` API is not worth adopting here.** It is a
  packet-level API that feeds *elementary* A/V frames to the hardware decoder, and
  requires the app to demux containers itself (e.g. an FFmpeg/WASM pipeline). It
  only pays off for codecs AVPlay cannot hardware-decode (AV1, RTP/RTSP via the
  sockets extension) — none of which are in Sworm's current path.

## What Tizen offers

| Capability | Applies to Sworm? |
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

## Why the current design is already the right one

- Direct play is zero-transcode: the Rust backend serves byte ranges
  (`/media/*`), AVPlay hardware-decodes. CPU ≈ 0 and there is no demux in JS.
- The backend already does release parsing/ranking (`parse_size_bytes`,
  `parse_codec`, `parse_resolution`, `score_stream`) in Rust, where it is fast and
  testable — offloading it to the client is not a win on its own.

## The spike (`modules/rank-wasm`)

To prove standard WASM runs on the target, a small, dependency-free Rust crate was
compiled to `wasm32-unknown-unknown` (no `wasm-bindgen`): it exposes `release_score`
and `parse_size` over a trivial numeric ABI (caller writes UTF-8 into exported
linear memory, reads a number back). It mirrors the backend's stream scoring.

- Build: `pnpm build:wasm` (or `cargo build --release --target wasm32-unknown-unknown -p sworm-rank-wasm`).
- Artifact: `client/src/wasm/rank.wasm` (~60 KB), bundled by Vite via `?url`.
- Loader: `client/src/lib/streamScore.ts` (with a pure-JS fallback).
- Integration: `PlayerInfoOverlay` shows a **"Compatibility"** row computed
  on-device from the resolved release metadata — `0` = rejected, higher = better.

This is intentionally a spike: the backend remains the source of truth for stream
selection. The WASM path demonstrates the mechanism and could later host
client-side ranking for a hypothetical in-app stream picker, or any other hot
compute, without adding a native dependency.

## Possible future work (only if a need appears)

1. **AV1 / unsupported-codec fallback** — the one place `Tizen WASM Player` (or a
   software decoder) would matter. High effort: FFmpeg.wasm demux + decode on a
   low-power TV, and it needs the Samsung Emscripten SDK. Not recommended until a
   concrete codec gap is observed.
2. **Client-side release ranking** — expand the spike into a real stream picker
   that scores/orders releases locally. Low value while the backend does it.
3. **Offline search normalization** — WASM could normalize/rank search results
   client-side to cut round-trips; again marginal for a single-user server.
