# Sworm → Harbor / Kroma Execution Roadmap

Sequential, phase-by-phase plan to take Sworm from its current raw state to the
target state: an immersive **Harbor** UI and **Kroma**-grade performance on
Samsung Tizen 9.0 (low-power ARM).

> Handoff document for the autonomous Builder Agent. Each phase gates the next:
> do not begin a phase until the previous phase's Success Criteria are objectively met.

## Current-state facts (baseline)

- Focus styling is already compositor-only (`transform` / `background-color` /
  `outline-color`) in `client/src/index.css:36`, **but** `FocusableCard.tsx:34`
  uses native `scrollIntoView` (layout-thrashing) and `.card__play` uses a CSS
  `drop-shadow` filter (`index.css:205`) — both violate the GPU budget.
- Hero is a synthetic gradient (`client/src/components/Hero.tsx`,
  `client/src/lib/theme.ts`); the backend returns `poster_url: None`
  (`backend/src/api/library.rs:157`) and only serves SVG placeholders
  (`backend/src/api/poster.rs`).
- Player already uses AVPlay but drives time via a 500ms `setInterval` poll
  (`client/src/components/player/MediaSurface.tsx:49-55`) instead of native
  callbacks; no buffering/error handling.

---

## Phase 1 — Spatial Optimization (Kroma Foundation)

**Phase Goal:** Make every D-pad action commit within a single compositor frame
with zero layout thrash, so 60fps traversal is guaranteed before any visual work.

### Autonomous Tasks

1. **Audit and neutralize non-compositor properties.** Enumerate every
   animated/transitioned CSS property and every focus-path JS write; remove all
   `filter` / `drop-shadow` / `backdrop-filter` and any property that changes box
   geometry during focus/scroll.
2. **Replace `scrollIntoView` with transform-based shelf panning.** Swap the
   native scroll at `client/src/components/FocusableCard.tsx:34` for a
   `translate3d` row transform computed from the focused index.
3. **Batch focus commits in `requestAnimationFrame`.** Route all focus-driven DOM
   mutations (scroll offset, hero, focus ring) through a single rAF tick so one
   keypress produces exactly one paint.
4. **Virtualize shelves.** Window each horizontal row to a visible slice +
   overscan so catalog size never scales DOM node count.
5. **Install a measurement harness.** Add a debug-gated rAF FPS meter + long-task
   detector to prove the budget is met on the emulator.

### Implementation Directives

- Use `translate3d` for all movement; never `left` / `top` / `margin` /
  `scrollLeft` on the focus path.
- Animate only `transform`, `opacity`, `background-color`, `outline-color`.
  No CSS `filter` / `backdrop-filter` / `box-shadow` anywhere in the hot path
  (remove the `.card__play` `drop-shadow`).
- Virtualization must remain spatial-navigation-safe: prefer a custom
  `translate3d` windowed list over `react-window`, because `react-window` unmounts
  offscreen nodes and thereby drops them from the norigin focus registry.
  If `react-window` is used, focus keys must stay deterministic and the focus
  registry must be reconciled on every window shift. Overscan must cover at least
  one full spatial step in each direction.
- Register only mounted nodes; drive scroll containment from the focus index, not
  `scrollIntoView`.
- Apply `will-change: transform` **only** to the currently focused/animating node;
  strip it when idle. Use `content-visibility: auto` on offscreen shelves.
- `prefers-reduced-motion` must disable all transitions.

### Success Criteria

- Scripted 100-card traversal on the Tizen emulator holds 60fps with zero frames
  >16.6ms (FPS harness output).
- `Performance` profile shows no forced reflow/layout during traversal (zero
  "Recalculate Style" spikes on keypress).
- Computed styles contain no `filter` / `backdrop-filter`; DOM node count stays
  flat as the catalog grows past 200 items.

---

## Phase 2 — UI/UX Implementation (Harbor)

**Phase Goal:** Deliver the immersive Harbor UI — real Hero backdrops, refined
typography, and seamless focus states — without reintroducing any non-compositor cost.

### Autonomous Tasks

1. **Surface real artwork end-to-end.** Populate `poster_url` in
   `backend/src/api/library.rs:157` and add a landscape/backdrop art source
   (provider metadata when available, else `/api/v1/media/{id}/poster` SVG
   fallback); expose it in `MediaSummary`.
2. **Rebuild Hero with real backdrops.** Replace the `heroGradient` fill
   (`client/src/components/Hero.tsx`) with layered imagery + a pre-rendered dim
   gradient overlay (no blur), dual-layer opacity crossfade, and offscreen
   preloading.
3. **Define a TV type/space token system.** Establish a scale, spacing, and accent
   tokens (Tailwind v4 theme extension or CSS custom props) and apply them to
   `spotlight`, `shelf`, `badge`, and `card` typography.
4. **Refine focus states.** Rebuild the `.tv-focusable` treatment into an elegant
   focus language (scale + accent ring + subtle lift) using only compositor
   properties; add enter/pressed states.
5. **Add loading/empty/error/skeleton states.** Transform-animated shimmer (no
   filter), with lazy image loading (`loading="lazy"`, `decoding="async"`) and caching.

### Implementation Directives

- Debounce Hero image state by **300ms** before committing; crossfade two stacked
  layers via `opacity`; preload the next likely backdrop offscreen.
- No `backdrop-filter` blur — use the existing pre-rendered gradient dim
  (`Hero.tsx` / `index.css:80`).
- All imagery lazy-loaded and async-decoded; never decode a full-res image for a
  280px card.
- Focus ring must remain `outline-color` / `transform` / `background-color` only;
  no repaint-triggering glow.

### Success Criteria

- Visual parity with the Harbor reference on the emulator at 1080p; focus
  transition is single-frame.
- Hero swap during fast horizontal traversal causes no dropped frame (FPS
  harness) and no image flash.
- Network panel shows images fetched once and cached; offscreen images released.

---

## Phase 3 — Native Player Integration

**Phase Goal:** Complete and harden the Tizen AVPlay path so play/pause/seek/resume
are native, callback-driven, and glitch-free, fully decoupled from the OSD UI.

### Autonomous Tasks

1. **Replace polling with native AVPlay callbacks.** Drive time from
   `ontimeupdate` / listener callbacks instead of the `MediaSurface.tsx:49-55`
   `setInterval` poll; handle `buffering`, `error`, and `completed` events.
2. **Harden the AVPlay lifecycle.** Correct `open → setDisplayRect → prepare →
   play` ordering, display-mode setup, and full teardown on unmount to prevent
   leaks/black frames.
3. **Build the OSD control set.** Focusable play/pause, a scrubbing seek bar
   (D-pad left/right), 15s fine-seek, and back; drive them through the
   `MediaSurfaceHandle` only.
4. **Persist resume state.** POST to `/api/v1/playback/progress` throttled
   (e.g., every 5s + on exit); resume from `media.resume.position_ms` on open
   (already seeded).
5. **Add buffering/error UX.** Compositor-only spinner, retry on network error,
   and graceful fallback to the HTML5 `<video>` engine for unsupported codecs
   (path already exists).

### Implementation Directives

- Use the Tizen AVPlay API (`webapis.avplay`), not HTML5 `<video>`, as the
  primary TV engine.
- Time/state updates must come from native callbacks, not `setInterval` polling.
- Never render the OSD inside the AVPlay object; keep it as an overlay (already
  the case) and toggle via `opacity` only.
- Keep the `MediaSurface` imperative-handle API stable so the OSD stays decoupled.

### Success Criteria

- Play/pause/seek/resume all verified on the Tizen emulator via AVPlay; no polling
  timers active.
- Resume position persists across app relaunch and deep-link launch.
- No white flash or dropped frame on open/close; buffering spinner appears on slow
  start and error retry works.

---

## Phase 4 — Polish

**Phase Goal:** Make the app crash-resistant, memory-bounded, and release-ready
across deep-link, back-navigation, and soak scenarios.

### Autonomous Tasks

1. **Enforce VRAM/DOM budgets.** Cap mounted nodes, release offscreen shelf images
   on unmount, cap concurrent Hero layers to 2, and verify heap stability via
   devtools snapshots.
2. **Close navigation edge cases.** Back-key behavior across all screens, focus
   restoration when returning from the player, focus trap inside the player OSD,
   per-shelf focus memory, and the deep-link → player → home path.
3. **Accessibility + motion pass.** Full `prefers-reduced-motion`, visible focus
   states, screen-reader labels, high-contrast focus ring.
4. **Resilience.** Global error boundary, API retry, and graceful offline behavior
   with no white screens.
5. **Release QA.** Run `typecheck`, `lint`, and `cargo test`; build (`build:tizen`)
   + `package:wgt`; install on the emulator; execute a scripted smoke test recording
   FPS and memory.

### Implementation Directives

- Maintain a strict image pool with explicit release; no unbounded `<img>` retention.
- All added motion respects `prefers-reduced-motion`.
- Do not regress Phase 1–3 guarantees; any new visual must be compositor-only.

### Success Criteria

- Zero console errors during the smoke test; 30-minute soak shows no OOM, no crash,
  and flat heap.
- Deep-link launch, back-navigation, focus restoration, and seek all behave
  correctly on the emulator.
- `pnpm build:tizen` + `package:wgt` succeed and the WGT installs and launches from
  Smart Hub.
