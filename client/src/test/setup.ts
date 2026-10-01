import "@testing-library/jest-dom/vitest"
import { cleanup } from "@testing-library/react"
import { afterEach } from "vitest"

// jsdom does not implement scrollIntoView, which Shelf's rAF reveal calls when
// focus moves. Stub it so the deferred callback never throws as an unhandled
// error after a test has finished.
if (typeof Element !== "undefined" && !Element.prototype.scrollIntoView) {
  Element.prototype.scrollIntoView = () => {}
}

// Unmount every React tree between tests. RTL does not auto-clean without the
// Vitest globals, and cleanup also releases the focus nodes each tree
// registered with the spatial-navigation store.
afterEach(() => {
  cleanup()
})
