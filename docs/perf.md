# Performance measurement procedure

Phase 1 defines performance objectively, so the same evidence must be
reproducible on the physical TV, the emulator, and a desktop browser.

## Enabling the harness

The harness is off by default and only starts when explicitly enabled:

- append `?perf=1` to the app URL, or
- set `localStorage.swormharbor_perf = "1"`, or
- build with `VITE_PERF=1` (e.g. a debug TV build), or
- run the Vite dev server (enabled automatically in dev).

When active it prints a one-second summary to the console, renders an on-screen
HUD (top-right), and exposes:

```js
window.__swormharborPerf.snapshot() // totals + last window
window.__swormharborPerf.reset()    // zero the counters before a run
window.__swormharborPerf.history()  // per-second windows
```

Reported fields: `fps`, `droppedFrames` (delta ≈ 2× the 16.67ms budget),
`longFrames` (hitching, > 1.1× budget), `worstFrameMs`.

## Physical TV run

1. Build a debug TV bundle so the HUD is always on:
   ```bash
   cd client
   VITE_PERF=1 SWORMHARBOR_SERVER_IP=<PC_LAN_IP> VITE_API_BASE_URL=http://<PC_LAN_IP>:8080 pnpm build:tizen
   pnpm exec node scripts/package-wgt.mjs --skip-build
   ```
2. Install and launch on the panel:
   ```bash
   tizen install -n client/wgt/SwormHarbor.wgt -s <TV_IP>:26101
   tizen run -p SwormHarborApp.SwormHarbor -s <TV_IP>:26101
   ```
3. Drive a traversal with the remote: hold **Right** across the longest shelf
   (~100 cards), then **Up/Down** through every row, then open the player and
   close it several times.
4. Read `FPS`, `drop`, `hitch`, and `worst` off the HUD (or pull
   `window.__swormharborPerf.snapshot()` via the Web Inspector when available).

## PowerShell baseline (desktop proxy, Chromium)

The desktop browser shares Tizen 9.0's Chromium engine family, so it is a useful
pre-flight check. Serve the built app and drive it over CDP with `?perf=1`
(see the CDP traversal scripts used during development), then read
`window.__swormharborPerf.snapshot()`.

## Passing thresholds

- `fps` stays at ~60 during continuous traversal on the panel.
- `droppedFrames` and `longFrames` do not increase over the run (steady state).
- Mounted `.card` nodes stay bounded by the visible window + overscan regardless
  of catalog size (horizontal virtualization + `content-visibility` on rows).
- Heap is flat after repeated player open/close (Phase 5 soak).
