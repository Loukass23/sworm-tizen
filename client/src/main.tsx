import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import "./index.css"
import "./lib/navigation"
import { initTizenDeepLink } from "@/services/tizenDeepLink"
import { initPerfMonitor } from "@/lib/perf"
import { reportClientError } from "@/lib/reportError"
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
