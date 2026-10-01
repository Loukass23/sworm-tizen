/**
 * Harbor theme presets.
 *
 * Ported from Harbor's `src/lib/theme.ts` (github.com/harborstremio/harbor,
 * MIT). Harbor's theme engine drives the entire UI from twelve `--color-*`
 * CSS custom properties; this module ships the same eleven presets with their
 * exact token values, plus Harbor's seven font pairings.
 *
 * `applyTheme` writes the tokens onto `<html>`, sets the font pair, the app
 * background, and the `data-theme-*` attributes Harbor uses to select layout /
 * card / button / bokeh variants.
 */

export type ThemeTokenKey =
  | "--color-canvas"
  | "--color-surface"
  | "--color-elevated"
  | "--color-raised"
  | "--color-ink"
  | "--color-ink-muted"
  | "--color-ink-subtle"
  | "--color-edge"
  | "--color-edge-soft"
  | "--color-accent"
  | "--color-accent-soft"
  | "--color-danger"

export type ThemeTokens = Record<ThemeTokenKey, string>

export type ThemePresetId =
  | "cool-grey"
  | "nord"
  | "stremio"
  | "crunch"
  | "tokyo-night"
  | "dracula"
  | "forest"
  | "noir"
  | "aurora"
  | "minui"
  | "velvet"

export type ThemeLayout =
  | "sidebar"
  | "topdock"
  | "rail"
  | "stremio"
  | "minui"
  | "dracula"
  | "nord"
  | "forest"
  | "royal"
  | "cinematic"
  | "custom"

export type ThemeCardStyle = "flat" | "glass" | "stremio" | "minui" | "crunch" | "noir" | "custom"
export type ThemeButtonStyle = "flat" | "glossy" | "minui" | "crunch" | "noir" | "custom"

export type FontPairId =
  | "sentient-switzer"
  | "fraunces-inter"
  | "general-sans"
  | "cabinet-switzer"
  | "plex"
  | "plus-jakarta"
  | "system"

export interface FontPair {
  id: FontPairId
  name: string
  blurb: string
  display: string
  sans: string
}

export interface ThemeBackground {
  image: string
  dim?: number
}

export interface ThemePreset {
  id: ThemePresetId
  name: string
  blurb: string
  swatch: [string, string, string]
  tokens: ThemeTokens
  background?: ThemeBackground
  layout?: ThemeLayout
  cardStyle?: ThemeCardStyle
  buttonStyle?: ThemeButtonStyle
  fontPair?: FontPairId
  bokeh?: boolean
  /** `light` flips the browser `color-scheme`; defaults to `dark`. */
  scheme?: "dark" | "light"
}

export const THEME_PRESETS: ThemePreset[] = [
  {
    id: "cool-grey",
    name: "Harbor",
    blurb: "What ships out of the box. Cool grey, warm amber accent.",
    swatch: ["#2c2e36", "#3a3d47", "#dcdde4"],
    tokens: {
      // sRGB equivalents of Harbor's oklch() tokens, so the default theme
      // renders on Tizen ≤ 8.0 (Chromium M108), which predates oklch().
      "--color-canvas": "#111213",
      "--color-surface": "#191b1c",
      "--color-elevated": "#252628",
      "--color-raised": "#323335",
      "--color-ink": "#f4f5f7",
      "--color-ink-muted": "#a3a5a6",
      "--color-ink-subtle": "#626365",
      "--color-edge": "rgba(60, 61, 63, 0.55)",
      "--color-edge-soft": "rgba(60, 61, 63, 0.25)",
      "--color-accent": "#f4a25c",
      "--color-accent-soft": "rgba(244, 162, 92, 0.18)",
      "--color-danger": "#c53637",
    },
  },
  {
    id: "nord",
    name: "Nord",
    blurb: "Cool grey-blue. Arctic and crisp.",
    swatch: ["#2e3440", "#434c5e", "#88c0d0"],
    tokens: {
      "--color-canvas": "#2e3440",
      "--color-surface": "#353a47",
      "--color-elevated": "#3b4252",
      "--color-raised": "#434c5e",
      "--color-ink": "#eceff4",
      "--color-ink-muted": "#d8dee9",
      "--color-ink-subtle": "#8b95a4",
      "--color-edge": "#4c566a8c",
      "--color-edge-soft": "#4c566a40",
      "--color-accent": "#88c0d0",
      "--color-accent-soft": "#88c0d02e",
      "--color-danger": "#bf616a",
    },
    layout: "nord",
  },
  {
    id: "stremio",
    name: "Stremio",
    blurb: "Purple accent, indigo gradient.",
    swatch: ["#0c0b11", "#1a173e", "#7b5bf5"],
    tokens: {
      "--color-canvas": "#0c0b11",
      "--color-surface": "#181434",
      "--color-elevated": "#1f1b3f",
      "--color-raised": "#2a2358",
      "--color-ink": "rgba(255,255,255,0.9)",
      "--color-ink-muted": "rgba(255,255,255,0.6)",
      "--color-ink-subtle": "rgba(255,255,255,0.35)",
      "--color-edge": "rgba(255,255,255,0.14)",
      "--color-edge-soft": "rgba(255,255,255,0.06)",
      "--color-accent": "#7b5bf5",
      "--color-accent-soft": "rgba(123,91,245,0.18)",
      "--color-danger": "#dc2626",
    },
    background: { image: "linear-gradient(41deg, #0c0b11 0%, #1a173e 100%)", dim: 0 },
    layout: "stremio",
    cardStyle: "stremio",
    fontPair: "plus-jakarta",
  },
  {
    id: "crunch",
    name: "Crunchy",
    blurb: "Charcoal chrome with a spice-orange accent. Bold and clean.",
    swatch: ["#000000", "#272727", "#ff640a"],
    tokens: {
      "--color-canvas": "#000000",
      "--color-surface": "#151515",
      "--color-elevated": "#272727",
      "--color-raised": "#414141",
      "--color-ink": "#ffffff",
      "--color-ink-muted": "#bbbbbb",
      "--color-ink-subtle": "#8c8c8c",
      "--color-edge": "rgba(255,255,255,0.10)",
      "--color-edge-soft": "rgba(255,255,255,0.05)",
      "--color-accent": "#ff640a",
      "--color-accent-soft": "rgba(255,100,10,0.18)",
      "--color-danger": "#c13937",
    },
    background: { image: "linear-gradient(180deg, #000 0%, #000 100%)", dim: 0 },
    layout: "topdock",
    cardStyle: "crunch",
    buttonStyle: "crunch",
    fontPair: "plus-jakarta",
  },
  {
    id: "tokyo-night",
    name: "Royal",
    blurb: "Deep navy with a warm orange accent.",
    swatch: ["#0c1118", "#1c2230", "#f08032"],
    tokens: {
      "--color-canvas": "#0c1118",
      "--color-surface": "#141a24",
      "--color-elevated": "#1c2230",
      "--color-raised": "#262d3d",
      "--color-ink": "#f5f6fa",
      "--color-ink-muted": "#b8bcca",
      "--color-ink-subtle": "#6d7384",
      "--color-edge": "#2e3647a0",
      "--color-edge-soft": "#2e36474d",
      "--color-accent": "#f08032",
      "--color-accent-soft": "#f080322e",
      "--color-danger": "#ef5a5a",
    },
    layout: "royal",
  },
  {
    id: "dracula",
    name: "Dracula",
    blurb: "Violet on graphite, bold accents. Easy on the eyes.",
    swatch: ["#282a36", "#44475a", "#bd93f9"],
    tokens: {
      "--color-canvas": "#282a36",
      "--color-surface": "#21222c",
      "--color-elevated": "#44475a",
      "--color-raised": "#565969",
      "--color-ink": "#f8f8f2",
      "--color-ink-muted": "#d6d6d0",
      "--color-ink-subtle": "#6272a4",
      "--color-edge": "#6272a48c",
      "--color-edge-soft": "#6272a440",
      "--color-accent": "#bd93f9",
      "--color-accent-soft": "#bd93f92e",
      "--color-danger": "#ff5555",
    },
    layout: "dracula",
  },
  {
    id: "forest",
    name: "Forest",
    blurb: "Greens, low saturation.",
    swatch: ["#1a221d", "#26312a", "#dde7df"],
    tokens: {
      // sRGB equivalents of Harbor's oklch() tokens (Tizen ≤ 8.0 / Chromium M108).
      "--color-canvas": "#0d140d",
      "--color-surface": "#151d15",
      "--color-elevated": "#1d271d",
      "--color-raised": "#283428",
      "--color-ink": "#f1f7f0",
      "--color-ink-muted": "#a4aea2",
      "--color-ink-subtle": "#626c60",
      "--color-edge": "rgba(57, 71, 57, 0.55)",
      "--color-edge-soft": "rgba(57, 71, 57, 0.25)",
      "--color-accent": "#7bd77f",
      "--color-accent-soft": "rgba(123, 215, 127, 0.18)",
      "--color-danger": "#d73337",
    },
    layout: "forest",
  },
  {
    id: "noir",
    name: "Noir",
    blurb: "Pure black. Clean.",
    swatch: ["#000000", "#0a0a0a", "#ffffff"],
    tokens: {
      "--color-canvas": "#000000",
      "--color-surface": "#070707",
      "--color-elevated": "#0e0e0e",
      "--color-raised": "#1a1a1a",
      "--color-ink": "#f5f5f5",
      "--color-ink-muted": "#9a9a9a",
      "--color-ink-subtle": "#555555",
      "--color-edge": "rgba(255,255,255,0.08)",
      "--color-edge-soft": "rgba(255,255,255,0.03)",
      "--color-accent": "#ffffff",
      "--color-accent-soft": "rgba(255,255,255,0.10)",
      "--color-danger": "#b94545",
    },
    background: { image: "linear-gradient(180deg, #000 0%, #000 100%)", dim: 0 },
    layout: "topdock",
    cardStyle: "noir",
    buttonStyle: "noir",
    fontPair: "general-sans",
  },
  {
    id: "aurora",
    name: "Aurora",
    blurb: "Liquid glass / Frutiger Aero. Glossy cards, bokeh sky.",
    swatch: ["#0c1a3a", "#1f4ea8", "#7cd6ff"],
    tokens: {
      "--color-canvas": "#06112a",
      "--color-surface": "rgba(255,255,255,0.04)",
      "--color-elevated": "rgba(255,255,255,0.07)",
      "--color-raised": "rgba(255,255,255,0.11)",
      "--color-ink": "#f4f9ff",
      "--color-ink-muted": "#c7d8ee",
      "--color-ink-subtle": "#7d96bd",
      "--color-edge": "rgba(255,255,255,0.18)",
      "--color-edge-soft": "rgba(255,255,255,0.08)",
      "--color-accent": "#7cd6ff",
      "--color-accent-soft": "rgba(124,214,255,0.18)",
      "--color-danger": "#ff7393",
    },
    background: {
      image:
        "radial-gradient(ellipse 90% 70% at 20% 0%, #2e7fd6 0%, #14397f 30%, #0a1c4e 60%, #050d28 100%), radial-gradient(ellipse 70% 60% at 80% 100%, #5e36b8 0%, transparent 60%)",
      dim: 0,
    },
    layout: "topdock",
    cardStyle: "glass",
    buttonStyle: "glossy",
    bokeh: true,
  },
  {
    id: "minui",
    name: "MinUI",
    blurb: "Floating icon dock. Crisp and light. Big targets, restrained chrome.",
    swatch: ["#f7f7f8", "#ffffff", "#0d7c66"],
    tokens: {
      "--color-canvas": "#f6f6f7",
      "--color-surface": "#ffffff",
      "--color-elevated": "#ffffff",
      "--color-raised": "#f1f1f2",
      "--color-ink": "#0a0a0c",
      "--color-ink-muted": "#3f3f46",
      "--color-ink-subtle": "#71717a",
      "--color-edge": "rgba(15,15,18,0.12)",
      "--color-edge-soft": "rgba(15,15,18,0.06)",
      "--color-accent": "#0d7c66",
      "--color-accent-soft": "rgba(13,124,102,0.12)",
      "--color-danger": "#b91c1c",
    },
    background: {
      image: "radial-gradient(ellipse 120% 70% at 50% -10%, #ffffff 0%, #f4f4f6 45%, #ececef 100%)",
      dim: 0,
    },
    layout: "minui",
    cardStyle: "minui",
    buttonStyle: "minui",
    fontPair: "general-sans",
    scheme: "light",
  },
  {
    id: "velvet",
    name: "Velvet",
    blurb: "Eggplant + champagne gold + serif. Old theatre, late night.",
    swatch: ["#1a0f1f", "#3a1f44", "#d4b562"],
    tokens: {
      "--color-canvas": "#160c1b",
      "--color-surface": "#1f1226",
      "--color-elevated": "#2b1934",
      "--color-raised": "#382242",
      "--color-ink": "#f6efe3",
      "--color-ink-muted": "#c4b6a2",
      "--color-ink-subtle": "#7a6c64",
      "--color-edge": "rgba(212,181,98,0.18)",
      "--color-edge-soft": "rgba(212,181,98,0.08)",
      "--color-accent": "#d4b562",
      "--color-accent-soft": "rgba(212,181,98,0.16)",
      "--color-danger": "#e87474",
    },
    background: {
      image: "radial-gradient(ellipse 100% 70% at 50% 0%, #3a1f44 0%, #1f1226 40%, #0c0610 100%)",
      dim: 0,
    },
    layout: "rail",
    cardStyle: "flat",
    buttonStyle: "flat",
    fontPair: "sentient-switzer",
  },
]

export const FONT_PAIRS: Record<FontPairId, FontPair> = {
  "sentient-switzer": {
    id: "sentient-switzer",
    name: "Sentient + Switzer",
    blurb: "Default. Humanist serif, warm sans.",
    display: '"Sentient", "Iowan Old Style", "Georgia", serif',
    sans: '"Switzer", "Inter", system-ui, sans-serif',
  },
  "fraunces-inter": {
    id: "fraunces-inter",
    name: "Fraunces + Inter",
    blurb: "Classic. Harbor's original pair.",
    display: '"Fraunces", "Iowan Old Style", "Georgia", serif',
    sans: '"Inter", system-ui, sans-serif',
  },
  "general-sans": {
    id: "general-sans",
    name: "General Sans",
    blurb: "Clean modern. Sans across the board.",
    display: '"General Sans", "Inter", system-ui, sans-serif',
    sans: '"General Sans", "Inter", system-ui, sans-serif',
  },
  "cabinet-switzer": {
    id: "cabinet-switzer",
    name: "Cabinet Grotesk + Switzer",
    blurb: "Editorial. Headline-strong display.",
    display: '"Cabinet Grotesk", "Inter", system-ui, sans-serif',
    sans: '"Switzer", "Inter", system-ui, sans-serif',
  },
  plex: {
    id: "plex",
    name: "IBM Plex",
    blurb: "Technical. IBM's open family.",
    display: '"IBM Plex Sans", system-ui, sans-serif',
    sans: '"IBM Plex Sans", system-ui, sans-serif',
  },
  "plus-jakarta": {
    id: "plus-jakarta",
    name: "Plus Jakarta Sans",
    blurb: "Stremio's typeface. Geometric humanist sans.",
    display: '"Plus Jakarta Sans", "Inter", system-ui, sans-serif',
    sans: '"Plus Jakarta Sans", "Inter", system-ui, sans-serif',
  },
  system: {
    id: "system",
    name: "System UI",
    blurb: "Whatever the TV uses.",
    display: 'system-ui, -apple-system, "Segoe UI", sans-serif',
    sans: 'system-ui, -apple-system, "Segoe UI", sans-serif',
  },
}

export const DEFAULT_THEME_ID: ThemePresetId = "cool-grey"

export function getTheme(id: string): ThemePreset {
  return THEME_PRESETS.find((t) => t.id === id) ?? THEME_PRESETS[0]
}

/** `#rrggbb` / `rgb()` / `rgba()` → "r, g, b", so CSS can build rgba() tints. */
function toRgbTriple(value: string): string {
  const hex = value.trim().match(/^#([0-9a-f]{6})$/i)
  if (hex) {
    const n = Number.parseInt(hex[1], 16)
    return `${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}`
  }
  const rgba = value.trim().match(/^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i)
  if (rgba) return `${Math.round(+rgba[1])}, ${Math.round(+rgba[2])}, ${Math.round(+rgba[3])}`
  return "244, 162, 92"
}

/**
 * Apply a preset to the document root: the twelve color tokens, the font pair,
 * the app background layers, and the Harbor `data-theme-*` attributes.
 */
export function applyTheme(id: string): void {
  if (typeof document === "undefined") return
  const theme = getTheme(id)
  const root = document.documentElement

  for (const [key, value] of Object.entries(theme.tokens)) {
    root.style.setProperty(key, value)
  }

  // Channel triples so CSS can tint with rgba() instead of color-mix(), which
  // is unsupported before Chromium M111 (Tizen ≤ 8.0).
  root.style.setProperty("--color-accent-rgb", toRgbTriple(theme.tokens["--color-accent"]))
  root.style.setProperty("--color-danger-rgb", toRgbTriple(theme.tokens["--color-danger"]))

  const pair = FONT_PAIRS[theme.fontPair ?? "sentient-switzer"] ?? FONT_PAIRS["sentient-switzer"]
  root.style.setProperty("--font-display", pair.display)
  root.style.setProperty("--font-sans", pair.sans)

  root.style.setProperty("--app-background", theme.background?.image ?? "none")
  root.style.setProperty("--app-background-dim", String(theme.background?.dim ?? 0))

  root.dataset.theme = theme.id
  root.dataset.themeLayout = theme.layout ?? "sidebar"
  root.dataset.themeCard = theme.cardStyle ?? "flat"
  root.dataset.themeButton = theme.buttonStyle ?? "flat"
  root.dataset.themeBokeh = theme.bokeh ? "on" : "off"
  root.style.colorScheme = theme.scheme === "light" ? "light" : "dark"
}
