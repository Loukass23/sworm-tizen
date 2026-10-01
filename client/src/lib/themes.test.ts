import { beforeEach, describe, expect, it } from "vitest"
import { applyTheme, DEFAULT_THEME_ID, getTheme, THEME_PRESETS } from "./themes"

const TOKEN_KEYS = [
  "--color-canvas",
  "--color-surface",
  "--color-elevated",
  "--color-raised",
  "--color-ink",
  "--color-ink-muted",
  "--color-ink-subtle",
  "--color-edge",
  "--color-edge-soft",
  "--color-accent",
  "--color-accent-soft",
  "--color-danger",
] as const

describe("themes", () => {
  beforeEach(() => {
    document.documentElement.removeAttribute("style")
    document.documentElement.removeAttribute("data-theme")
    document.documentElement.removeAttribute("data-theme-layout")
    document.documentElement.removeAttribute("data-theme-card")
    document.documentElement.removeAttribute("data-theme-button")
    document.documentElement.removeAttribute("data-theme-bokeh")
  })

  it("ships Harbor's eleven presets with unique ids", () => {
    expect(THEME_PRESETS).toHaveLength(11)
    const ids = THEME_PRESETS.map((theme) => theme.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(ids).toContain(DEFAULT_THEME_ID)
  })

  it("gives every preset the full Harbor token set", () => {
    for (const theme of THEME_PRESETS) {
      for (const key of TOKEN_KEYS) {
        expect(theme.tokens[key], `${theme.id} is missing ${key}`).toBeTruthy()
      }
      expect(theme.swatch).toHaveLength(3)
    }
  })

  it("falls back to the default preset for an unknown id", () => {
    expect(getTheme("does-not-exist").id).toBe(DEFAULT_THEME_ID)
  })

  it("writes the preset tokens and metadata onto the document root", () => {
    applyTheme("nord")
    const root = document.documentElement
    expect(root.style.getPropertyValue("--color-accent")).toBe("#88c0d0")
    expect(root.dataset.theme).toBe("nord")
    expect(root.dataset.themeLayout).toBe("nord")
    expect(root.dataset.themeBokeh).toBe("off")
  })

  it("applies the light color-scheme for the MinUI preset", () => {
    applyTheme("minui")
    expect(document.documentElement.style.colorScheme).toBe("light")
  })
})
