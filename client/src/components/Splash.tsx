/**
 * Boot splash. Covers the app while the first catalog load is in flight so the
 * Home room never flashes its loading skeleton. Mirrors the native Tizen splash
 * (`tizen:video_splash_screen` in config.xml) — same canvas, wordmark, and
 * accent rule — so the native → webview hand-off is seamless.
 *
 * Compositor-only: a single opacity fade on `data-leaving`, no layout.
 */
export function Splash({ leaving = false }: { leaving?: boolean }) {
  return (
    <div
      className="splash"
      data-leaving={leaving}
      role="status"
      aria-live="polite"
      aria-label="Loading SwormHarbor"
    >
      <div className="splash__center">
        <div className="splash__wordmark">SwormHarbor</div>
        <div className="splash__rule" />
        <div className="splash__sub">direct play · tizen 9.0</div>
        <div className="player__spinner splash__spinner" />
      </div>
    </div>
  )
}
