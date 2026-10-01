/**
 * Debug-gated performance harness.
 *
 * Phase 1 success is defined objectively: during a D-pad traversal the app must
 * hold ~60fps with no dropped frames and no frame hitching beyond the 60Hz
 * budget. This module provides the evidence:
 *
 *  * a `requestAnimationFrame` loop that measures frame deltas and reports
 *    dropped frames plus hitching frames (delta beyond the 60Hz budget +10%);
 *  * a `PerformanceObserver` for `longtask` entries (the browser's own >50ms
 *    main-thread tasks);
 *  * a rolling one-second summary logged to the console and exposed on
 *    `window.__swormharborPerf` so CDP / Playwright can assert on it directly.
 *
 * It is OFF by default and only starts when explicitly enabled (query param
 * `?perf=1`, `localStorage.swormharbor_perf === "1"`, or a dev build), so it never
 * taxes a shipping build or a playback session.
 */

const FRAME_BUDGET_MS = 1000 / 60
/**
 * A 60Hz vsync period is 16.667ms, so a literal ">16.6ms" test flags every
 * frame with timing jitter. We instead flag frames that exceed the budget by a
 * margin (a real hitch) and separately count dropped frames.
 */
const LONG_FRAME_MS = FRAME_BUDGET_MS * 1.1
const REPORT_INTERVAL_MS = 1000

export interface PerfWindow {
  /** Frames per second over the reporting window. */
  fps: number
  frames: number
  /** Frames that exceeded the 60Hz budget by >10% (a visible hitch). */
  longFrames: number
  /** Estimated dropped frames (a delta of ~2x the budget counts as one). */
  droppedFrames: number
  worstFrameMs: number
  avgFrameMs: number
  at: number
}

export interface PerfSnapshot extends PerfWindow {
  /** Frames observed since the monitor started. */
  totalFrames: number
  totalLongFrames: number
  totalDroppedFrames: number
  worstFrameMsOverall: number
  running: boolean
  history: PerfWindow[]
}

export interface PerfApi {
  snapshot: () => PerfSnapshot
  reset: () => void
  history: () => PerfWindow[]
}

class PerfMonitor {
  private running = false
  private rafId = 0
  private last = 0
  private windowStart = 0

  private totalFrames = 0
  private totalLongFrames = 0
  private totalDroppedFrames = 0
  private worstOverall = 0

  private windowFrames = 0
  private windowLongFrames = 0
  private windowDroppedFrames = 0
  private windowWorst = 0
  private windowSum = 0

  private lastWindow: PerfWindow = {
    fps: 0,
    frames: 0,
    longFrames: 0,
    droppedFrames: 0,
    worstFrameMs: 0,
    avgFrameMs: 0,
    at: 0,
  }

  private historyBuffer: PerfWindow[] = []
  private observer: PerformanceObserver | null = null

  start(): void {
    if (this.running || typeof window === "undefined") return
    this.running = true
    this.last = performance.now()
    this.windowStart = this.last
    this.attachObservers()
    this.rafId = requestAnimationFrame(this.tick)
    console.info("[perf] monitor started")
  }

  stop(): void {
    if (!this.running) return
    this.running = false
    cancelAnimationFrame(this.rafId)
    this.observer?.disconnect()
    this.observer = null
    console.info("[perf] monitor stopped", this.snapshot())
  }

  reset(): void {
    const now = performance.now()
    this.last = now
    this.windowStart = now
    this.totalFrames = 0
    this.totalLongFrames = 0
    this.totalDroppedFrames = 0
    this.worstOverall = 0
    this.windowFrames = 0
    this.windowLongFrames = 0
    this.windowDroppedFrames = 0
    this.windowWorst = 0
    this.windowSum = 0
    this.historyBuffer = []
    this.lastWindow = { fps: 0, frames: 0, longFrames: 0, droppedFrames: 0, worstFrameMs: 0, avgFrameMs: 0, at: 0 }
  }

  snapshot(): PerfSnapshot {
    return {
      ...this.lastWindow,
      totalFrames: this.totalFrames,
      totalLongFrames: this.totalLongFrames,
      totalDroppedFrames: this.totalDroppedFrames,
      worstFrameMsOverall: this.worstOverall,
      running: this.running,
      history: this.historyBuffer.slice(),
    }
  }

  history(): PerfWindow[] {
    return this.historyBuffer.slice()
  }

  private attachObservers(): void {
    if (typeof PerformanceObserver === "undefined") return
    try {
      this.observer = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          if (entry.duration <= LONG_FRAME_MS) continue
          console.warn(`[perf] long task ${entry.duration.toFixed(1)}ms`)
        }
      })
      this.observer.observe({ type: "longtask", buffered: true } as PerformanceObserverInit)
    } catch {
      // `longtask` unsupported on this engine — the rAF loop still covers us.
    }
  }

  private tick = (now: number): void => {
    if (!this.running) return

    const delta = now - this.last
    this.last = now
    if (delta > 0) {
      this.totalFrames += 1
      this.windowFrames += 1
      this.windowSum += delta
      if (delta > LONG_FRAME_MS) {
        this.totalLongFrames += 1
        this.windowLongFrames += 1
      }
      const dropped = Math.max(0, Math.round(delta / FRAME_BUDGET_MS) - 1)
      if (dropped > 0) {
        this.totalDroppedFrames += dropped
        this.windowDroppedFrames += dropped
      }
      if (delta > this.worstOverall) this.worstOverall = delta
      if (delta > this.windowWorst) this.windowWorst = delta
    }

    const elapsed = now - this.windowStart
    if (elapsed >= REPORT_INTERVAL_MS) {
      const frames = this.windowFrames
      const window: PerfWindow = {
        fps: frames > 0 ? (frames * 1000) / elapsed : 0,
        frames,
        longFrames: this.windowLongFrames,
        droppedFrames: this.windowDroppedFrames,
        worstFrameMs: this.windowWorst,
        avgFrameMs: frames > 0 ? this.windowSum / frames : 0,
        at: Math.round(now),
      }
      this.lastWindow = window
      this.historyBuffer.push(window)
      if (this.historyBuffer.length > 300) this.historyBuffer.shift()

      console.log(
        `[perf] fps=${window.fps.toFixed(1)} frames=${window.frames} ` +
          `dropped=${window.droppedFrames} hitching(>${LONG_FRAME_MS.toFixed(1)}ms)=${window.longFrames} ` +
          `worst=${window.worstFrameMs.toFixed(1)}ms`,
      )

      this.windowStart = now
      this.windowFrames = 0
      this.windowLongFrames = 0
      this.windowDroppedFrames = 0
      this.windowWorst = 0
      this.windowSum = 0
    }

    this.rafId = requestAnimationFrame(this.tick)
  }
}

export const perf = new PerfMonitor()

declare global {
  interface Window {
    __swormharborPerf?: PerfApi
    __swormharborPerfEnabled?: boolean
  }
}

function perfEnabled(): boolean {
  if (typeof window === "undefined") return false
  if (window.__swormharborPerfEnabled === true) return true
  try {
    if (new URLSearchParams(window.location.search).has("perf")) return true
  } catch {
    // ignore malformed location
  }
  try {
    if (window.localStorage.getItem("swormharbor_perf") === "1") return true
  } catch {
    // storage disabled
  }
  if (import.meta.env.VITE_PERF === "1") return true
  return import.meta.env.DEV
}

/** On-screen readout so the harness is usable on-device without a debugger. */
function mountPerfHud(): void {
  if (typeof document === "undefined" || document.getElementById("swormharbor-perf-hud")) return
  const hud = document.createElement("div")
  hud.id = "swormharbor-perf-hud"
  hud.style.cssText = [
    "position:fixed",
    "top:16px",
    "right:16px",
    "z-index:2147483647",
    "padding:8px 12px",
    "border-radius:8px",
    "background:rgba(0,0,0,0.72)",
    "color:#22d3ee",
    "font:600 16px/1.4 ui-monospace,monospace",
    "pointer-events:none",
    "white-space:pre",
  ].join(";")
  document.body.appendChild(hud)
  window.setInterval(() => {
    const snapshot = perf.snapshot()
    hud.textContent =
      `FPS ${snapshot.fps.toFixed(1)}\n` +
      `drop ${snapshot.totalDroppedFrames}\n` +
      `hitch ${snapshot.totalLongFrames}\n` +
      `worst ${snapshot.worstFrameMsOverall.toFixed(1)}ms`
  }, 500)
}

/** Expose the API on `window` and start the monitor when enabled. */
export function initPerfMonitor(): void {
  if (typeof window !== "undefined") {
    window.__swormharborPerf = {
      snapshot: () => perf.snapshot(),
      reset: () => perf.reset(),
      history: () => perf.history(),
    }
  }
  if (perfEnabled()) {
    perf.start()
    mountPerfHud()
  }
}
