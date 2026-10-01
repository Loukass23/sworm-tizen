import "@testing-library/jest-dom/vitest"
import { cleanup } from "@testing-library/react"
import { afterEach } from "vitest"

// Unmount every React tree between tests. RTL does not auto-clean without the
// Vitest globals, and cleanup also releases the focus nodes each tree
// registered with the spatial-navigation store.
afterEach(() => {
  cleanup()
})
