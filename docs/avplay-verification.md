# AVPlay on-device verification (Phase 3)

Phase 3 hardens the Tizen **AVPlay** path. The native lifecycle is strictly

```
open → setDisplayRect → setDisplayMethod → setListener → prepareAsync
     → (seekTo resume) → play
```

with time / state / buffering / completion / error all delivered through native
callbacks — **no polling timers**. This document is the scripted evidence run on
the physical panel; the equivalent behaviour is unit-tested in
`client/src/components/player/MediaSurface.test.tsx`.

## What changed in Phase 3

- **HTML5 `<video>` fallback.** If `prepareAsync` errors or `onerror` fires
  (a codec that slipped past the backend TV-playability guard), `MediaSurface`
  tears AVPlay down, hides the `<object>` plane, and retries the same URL through
  an HTML5 `<video>`. Only a *second* failure (on the video element) reaches the
  OSD.
- **Bounded buffering.** `setTimeoutForBuffering(30s)` is set before prepare; the
  `prepareAsync` handshake has a 15s client-side timeout; and `PlayerScreen` has a
  45s playhead-stall watchdog. A slow/uncached torrent therefore ends in the
  error/retry surface rather than an endless spinner.
- **Resume hardening.** Seek targets are recorded immediately (not on the next
  `oncurrentplaytime`), and pause persists right away, so exiting just after a
  seek or pause never saves the pre-seek position.
- **Audio edge cases.** The Audio OSD button is non-focusable when the stream
  reports no audio tracks (probed once the playhead moves).
- **Diagnostics.** AVPlay failures are reported through the client beacon
  (`GET /api/v1/clientlog`) with the fallback decision, so on-device failures
  surface in the backend log.

## Build & deploy

```bash
# Debug build with the perf HUD always on (optional but useful below).
cd client
VITE_PERF=1 SWORMHARBOR_SERVER_IP=<PC_LAN_IP> VITE_API_BASE_URL=http://<PC_LAN_IP>:8080 pnpm build:tizen
cd ..

pnpm deploy:tizen --target <TV_IP> --profile SwormHarbor
```

The backend log doubles as the diagnostics channel: every client-side failure is
appended via the beacon, so keep `RUST_LOG=info` visible while running.

## Automated Playwright smoke run

The D-pad flow can be driven automatically over CDP against the emulator / Web
Inspector (or a local Vite server), asserting the chrome and overlay behaviour
without a human at the remote:

```bash
cd client
node scripts/player-smoke.mjs --cdp http://localhost:<inspector-port>
# or against the dev server:
node scripts/player-smoke.mjs --url http://localhost:5173 --headed
```

It checks: player mounts, the transport autofocuses **Play/Pause**, the Streams
panel opens and **Back closes only the panel**, a bare Back does **not** exit, and
the **Back chip opens the leave confirmation**. Exits non-zero on the first
failure. (Visual assertions can additionally be inspected with the
`deepseek-v4-flash-vision-exp` model via the Playwright MCP.)

## Script

| # | Step | Pass condition | Covers |
|---|------|----------------|--------|
| 1 | Open a resolved catalog stream (TorBox direct URL) | Smooth hardware decode, no software-decode jank; `avplay` transitions `IDLE→READY→PLAYING` in the console | Hardware decode |
| 2 | Open **Audio** and switch tracks | Each row shows a language name (not "Track N") + codec; switching swaps the audio with no white flash | Audio-track switching |
| 3 | Pause, then seek ±15s, resume | Seek is instant and lands on the intended position; no spinner hang | Seek / resume |
| 4 | Exit mid-stream, relaunch the app, replay the title | Playback resumes at the saved position (catalog item and a local file) | Resume persistence |
| 5 | Open a slow / uncached torrent | Spinner appears, then either plays or shows error + **Retry** — never spins forever | Buffering hardening |
| 6 | Press **Retry** after step 5 | A fresh `open → prepare → play` cycle runs | Error/retry |
| 7 | Force an unsupported source (e.g. a DTS/remux release), play | AVPlay fails over to the HTML5 `<video>` plane; playback continues or the video element surfaces the error | Codec fallback |
| 8 | Back / close + reopen the player several times | No white flash, no dropped frame; read the perf HUD (see `docs/perf.md`) | Clean teardown / VRAM |
| 9 | Open **Streams** from the rail, press Back | The picker closes; playback keeps going (no exit) | Innermost-first back / focus trap |
| 10 | Bare OSD, press Back | Nothing exits (the ring stays in the chrome) | Back is a no-op at the root |
| 11 | Press the rail **Back** chip (or remote **Stop**) | A "Leave this stream?" prompt appears; **Keep watching** returns, **Leave** exits | Leave confirmation |
| 12 | Open the player and watch the chrome | The transport row appears with **Play/Pause** ringed first (autofocus), Rewind/Forward beside it, and the Back/Streams/Audio/Info rail below | Primary-control access |

## Overlay, focus & back-key behaviour

Back is **innermost-first** and never drops the viewer out of playback by
accident:

| Open overlay | Back does |
|---|---|
| "Leave this stream?" prompt | Dismisses the prompt (keep watching) |
| Audio / Streams / Info panel | Closes that panel |
| Nothing (bare OSD) | Nothing — the ring stays in the chrome; **no exit** |

Focus is trapped: while a panel or dialog is open its scope is a **focus
boundary**, so the D-pad cannot reach the OSD or the room underneath. Focus entry
is deterministic (the panel's first/active row is ringed on mount).

Leaving playback is explicit: the rail **Back** chip or the remote **Stop** key
opens the "Leave this stream?" confirmation; only **Leave** exits (progress is
saved first). `onstreamcompleted` still returns automatically on end of stream.

This is enforced by `useBackKey` (a mount-ordered stack: only the most recently
mounted handler runs) and `isFocusBoundary` (a mount-ordered trap stack).

## Signals to watch

- **`[avplay] … falling back to HTML5 video`** in the console (or a `[avplay]`
  beacon entry) means the fallback engaged — expected for step 7, a defect
  otherwise.
- **`Playback stalled`** on screen means the 45s watchdog fired — a genuinely
  stuck stream, not a dead spinner.
- The perf HUD (`docs/perf.md`) should show ~60fps and steady `droppedFrames`
  across repeated open/close.

## Success criteria (Phase 3)

- Play/pause/seek/resume verified on the panel via AVPlay; **no polling timers**.
- No white flash or dropped frame on open/close; the buffering spinner appears on
  a slow start and error retry works.
- A codec AVPlay rejects degrades to HTML5 `<video>` instead of dead-ending.
