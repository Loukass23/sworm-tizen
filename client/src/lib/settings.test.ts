import { beforeEach, describe, expect, it, vi } from "vitest"
import {
  allSettings,
  getSetting,
  hydrateSettings,
  setSetting,
  subscribeSettings,
} from "./settings"

describe("settings store", () => {
  beforeEach(() => {
    localStorage.clear()
    // Reset the module cache by round-tripping through hydrate is not possible,
    // so clear the known keys instead.
    hydrateSettings({})
  })

  it("returns the fallback for an unset key", () => {
    expect(getSetting("missing", "fallback")).toBe("fallback")
  })

  it("persists values to localStorage and exposes them globally", () => {
    setSetting("theme", "dracula")
    expect(getSetting("theme")).toBe("dracula")
    expect(allSettings().theme).toBe("dracula")
    expect(JSON.parse(localStorage.getItem("swormharbor.settings.v1") ?? "{}").theme).toBe("dracula")
  })

  it("notifies subscribers on change", () => {
    const listener = vi.fn()
    const unsubscribe = subscribeSettings(listener)
    setSetting("theme", "noir")
    expect(listener).toHaveBeenCalled()
    unsubscribe()
  })

  it("merges authoritative settings without dropping existing keys", () => {
    setSetting("theme", "forest")
    hydrateSettings({ region: "US" })
    expect(getSetting("theme")).toBe("forest")
    expect(getSetting("region")).toBe("US")
  })
})
