import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import "./index.css"
import "./lib/navigation"
import { initTizenDeepLink } from "@/services/tizenDeepLink"
import App from "@/App.tsx"

const container = document.getElementById("root")
if (!container) {
  throw new Error("Root element #root not found")
}

// Register the Tizen AppControl boot listener (no-op in a desktop browser).
initTizenDeepLink()

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
