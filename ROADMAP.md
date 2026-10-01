# SwormHarbor → Harbor / Kroma Execution Roadmap

Sequential, phase-by-phase plan to take SwormHarbor to its target state: an immersive
**Harbor** UI, **Kroma**-grade performance, and full tracking integration on
Samsung Tizen 9.0 (low-power ARM).

> Handoff document for the autonomous Builder Agent. Each phase gates the next:
> do not begin a phase until the previous phase's Success Criteria are objectively met.

## Current state (implemented)

- **Custom index-based spatial navigation** replaces norigin:
  `client/src/lib/navigation.ts` exposes `useFocusable` / `useScopeLayout` /
  `setFocus` with `grid` / `row` / `column` / `auto` layouts, a mounted-node
  fallback for windowed grids, and one rAF-throttled move per frame. No DOM
  measurement on the focus path; only `transform` / `opacity` /
  `background-color` / `outline-color` are animated.
- **Catalog-first dashboard** (`client/src/App.tsx`, `HomeView.tsx`): Popular /
  New / Featured rows for Movies and Series, sourced from Cinemeta
  (`backend/src/api/catalog.rs`), rendered as virtualized, transform-panned shelves.
- **Search + series picker**: on-screen-keyboard search (`SearchView.tsx`) and a
  season/episode picker (`SeriesDetailView.tsx`), both driven by the same nav grid.
- **Player OSD** (`PlayerScreen.tsx`): Back / Play-Pause / Info / Audio in a
  dedicated button row, a scrub bar that owns Left/Right seeking, buffering
  spinner, error/retry, and a stream-info overlay with a WASM-computed
  "Compatibility" score.
- **Provider pipeline** (`backend/src/providers/`, `api/streams.rs`): Stremio →
  TorBox resolution, Cinemeta catalog/search/meta endpoints, stream caching,
  exact-title search ranking.
- **Observability**: `TraceLayer` request logging + a client-side error beacon
  (`GET /api/v1/clientlog`) so on-device failures surface in the backend log.
- **WASM spike**: `modules/rank-wasm` + `client/src/lib/streamScore.ts`
  (see `docs/wasm-investigation.md`). Standard WebAssembly is confirmed viable on
  Chromium M120; `Tizen WASM Player` was evaluated and rejected for now.

> Local library (scanner-backed) content was intentionally shelved in favour of
> the catalog-first dashboard; it can be re-introduced as a source in Phase 2.

## Phase 1 — Performance hardening (verify & close gaps)

**Phase Goal:** Prove the compositor budget on the real panel and close the
remaining VRAM/DOM leaks so 60fps traversal is guaranteed before further work.

### Autonomous Tasks

1. **Run the FPS harness on the TV.** Drive the `perf` HUD on the physical Tizen 9.0
   panel (not just the emulator/browser) during a 100-card traversal; record
   long-task (>16.6ms) and dropped-frame counts.
2. **Audit `will-change` discipline.** Confirm it is applied only to the focused /
   animating node and stripped when idle; add `content-visibility: auto` to
   offscreen shelves if not already present.
3. **Enforce VRAM/DOM budgets.** Cap mounted shelf nodes + concurrent Hero layers,
   and verify heap stability across repeated player open/close with devtools snapshots.
4. **Re-verify `prefers-reduced-motion`** across all newly added screens (search
   keyboard, episode grid, OSD).

### Success Criteria

- The scripted traversal holds 60fps on the physical TV with zero frames >16.6ms.
- No forced reflow during traversal; DOM node count stays flat as catalogs grow.
- Heap is flat after a 30-minute soak of open/close cycles.

## Phase 2 — Catalog & content polish

**Phase Goal:** Make the catalog experience feel complete and reconnect optional
local content without regressing the catalog-first flow.

### Autonomous Tasks

1. **Local library re-integration (optional source).** Add a `Library` toggle or a
   merged view so scanner-backed `media_items` (Movies/Series/Anime) appear
   alongside Cinemeta rows; unify the two behind the existing `Playable` model.
2. **Resume & favorites for catalog items.** Extend `playback/progress` to a string
   key (`catalog:tt…` / `catalog:tt…:S:E`) so resume survives for titles with no
   local row; surface a "Continue Watching" row from persisted progress.
3. **Artwork + empty/error states.** Add image caching/eviction, series-poster
   fallbacks, and polished empty/error/skeleton states for every shelf.
4. **Search UX.** Add a results header with match counts, "no results" styling, and
   clear/back affordances on the keyboard row.

### Success Criteria

- Resume works for a catalog title across app relaunch (no local row required).
- The dashboard renders correctly with zero local files and with a populated library.

## Phase 3 — Native player hardening

**Phase Goal:** Verify and harden the Tizen AVPlay path on-device so
play/pause/seek/resume are native, callback-driven, and glitch-free.

### Autonomous Tasks

1. **Verify AVPlay on the physical TV.** Open a resolved stream (TorBox direct URL)
   and confirm hardware decode, audio-track switching, and clean teardown.
2. **Buffering/error hardening.** Confirm the buffering spinner and error/retry
   surface correctly for a slow/uncached torrent; ensure `onstreamcompleted`
   routes through the existing `onEnded` → back path.
3. **Resume persistence.** Persist `playback/progress` on the throttle cadence and
   on exit for both local and catalog items (Phase 2 keying).
4. **Subtitle/track edge cases.** Gracefully handle streams with no audio tracks
   and unsupported codecs (fall back to HTML5 `<video>` where possible).

### Success Criteria

- Play/pause/seek/resume verified on the Tizen panel via AVPlay; no polling timers.
- No white flash or dropped frame on open/close; buffering spinner appears on slow
  start and error retry works.

## Phase 4 — Tracking integration (Simkl)

**Phase Goal:** Sync watch state with [Simkl](https://simkl.com) so progress,
history, and watchlist survive outside the app and drive resume and "Up Next" rows.

### Autonomous Tasks

1. **Credentials + OAuth.** Add Simkl client id/secret to config and a tracker
   settings table; implement the Simkl OAuth2 PIN flow and persist access +
   refresh tokens in SQLite. The token never leaves the backend.
2. **Scrobble.** POST start/pause/stop scrobbles from playback, keyed by IMDb id
   (`tt…` / `tt…:S:E`), on the existing throttled `persist` cadence. Fire-and-forget:
   a failed sync must never block or disturb playback.
3. **Sync watchlist + history.** Import Simkl watchlist / "watching" / completed as
   dashboard rows (or merge with local progress); push "completed" on `onEnded`.
4. **Resume sync.** Map Simkl progress back into `playback_state` so resume works
   on a fresh install with no local DB.
5. **Rate-limit + idempotency.** Debounce writes, retry with backoff, and de-dupe
   repeated scrobbles for the same position.

### Implementation Directives

- Backend owns all Simkl HTTP and token storage; the TV never sees the token.
- Use IMDb ids as the canonical key (already the catalog's identity).
- Reuse the existing `provider_settings`/`tracker_settings` SQLite pattern.

### Success Criteria

- Play/pause/completed scrobbles reach Simkl for a catalog title; the Simkl
  watchlist renders as a dashboard row.
- Resume from Simkl progress works after a fresh install (no local DB).
- Tracker calls add no measurable latency or jank to playback.

## Phase 5 — Release & soak

**Phase Goal:** Make the app crash-resistant, memory-bounded, and release-ready
across deep-link, back-navigation, and soak scenarios.

### Autonomous Tasks

1. **Close navigation edge cases.** Back-key behavior across every screen, focus
   restoration returning from the player/detail, per-shelf focus memory, and the
   deep-link → player → home path (re-enable deep-link handling for catalog items).
2. **Accessibility + motion pass.** Full `prefers-reduced-motion`, visible focus
   states, screen-reader labels, high-contrast focus ring.
3. **Resilience.** Global error boundary + API retry + graceful offline behaviour
   with no white screens (the client beacon should stay silent during QA).
4. **Release QA.** Run `typecheck`, `lint`, and `cargo test`; build
   (`build:tizen`) + `package:wgt`; install on the panel; execute a scripted smoke
   test recording FPS and memory.

### Success Criteria

- Zero console errors (and zero client-log beacons) during the smoke test; a
  30-minute soak shows no OOM, no crash, and flat heap.
- Deep-link launch, back-navigation, focus restoration, seek, and scrobbling all
  behave correctly on the panel.
- `pnpm build:tizen` + `package:wgt` succeed and the WGT installs and launches from
  Smart Hub.
