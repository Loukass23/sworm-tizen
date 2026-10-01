import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import "./index.css"
import "./lib/navigation"
import { initTizenDeepLink } from "@/services/tizenDeepLink"
import { initPerfMonitor } from "@/lib/perf"
import { reportClientError } from "@/lib/reportError"
import { applyTheme, DEFAULT_THEME_ID } from "@/lib/themes"
import { getSetting, subscribeSettings } from "@/lib/settings"
import { initSettingsSync } from "@/lib/settingsSync"
import { initRemoteHost } from "@/lib/remoteHost"
import { ErrorBoundary } from "@/components/ErrorBoundary"
import { AvPlayOutlet } from "@/components/player/AvPlayOutlet"
import App from "@/App.tsx"

const container = document.getElementById("root")
if (!container) {
  throw new Error("Root element #root not found")
}

// Register the Tizen AppControl boot listener (no-op in a desktop browser).
initTizenDeepLink()

// Start the debug-gated frame-timing harness (no-op unless explicitly enabled).
initPerfMonitor()

// Apply the persisted theme before first paint, and re-apply whenever the
// active preset changes (Settings → Appearance, or a synced update).
function syncTheme(): void {
  applyTheme(getSetting("theme", DEFAULT_THEME_ID))
}
syncTheme()
subscribeSettings(syncTheme)

// Hydrate the synced preferences from the SwormHarbor server and start pushing local
// changes back (fire-and-forget; the local cache covers offline boots).
void initSettingsSync()

// Open the companion-remote room and connect the host socket.
void initRemoteHost()

// Surface (but never crash on) stray async/runtime failures.
window.addEventListener("unhandledrejection", (event) => {
  console.error("Unhandled promise rejection", event.reason)
  reportClientError("unhandledrejection", event.reason)
})
window.addEventListener("error", (event) => {
  console.error("Unhandled error", event.error ?? event.message)
  reportClientError(
    "error",
    `${event.message} @ ${event.filename}:${event.lineno}:${event.colno}`,
  )
})

createRoot(container).render(
  <StrictMode>
    <ErrorBoundary>
      <AvPlayOutlet />
      <div className="app-ui">
        <App />
      </div>
    </ErrorBoundary>
  </StrictMode>,
)
