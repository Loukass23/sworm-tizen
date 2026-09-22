import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import "./index.css"
import App from "@/App.tsx"
import { SpatialNavigationProvider } from "@/lib/spatial-navigation"

const container = document.getElementById("root")
if (!container) {
  throw new Error("Root element #root not found")
}

createRoot(container).render(
  <StrictMode>
    <SpatialNavigationProvider>
      <App />
    </SpatialNavigationProvider>
  </StrictMode>,
)
