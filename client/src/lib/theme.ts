import type { Progress } from "./api"

/**
 * Deterministic hue derived from a title, so placeholder art is stable and
 * distinct per item until real backdrop/poster imagery arrives in Phase 3.
 */
function titleHue(title: string): number {
  let hash = 0
  for (let i = 0; i < title.length; i += 1) {
    hash = (hash * 31 + title.charCodeAt(i)) % 360
  }
  return hash
}

export function heroGradient(title: string): string {
  const h = titleHue(title)
  return `linear-gradient(135deg, hsl(${h} 42% 24%), hsl(${(h + 40) % 360} 52% 12%) 55%, hsl(${(h + 80) % 360} 40% 5%))`
}

/** First alphanumeric glyph of a title, for gradient poster fallbacks. */
export function titleInitial(title: string): string {
  const match = title.trim().match(/[a-z0-9]/i)
  return match ? match[0].toUpperCase() : "?"
}

export function formatDuration(ms: number | null | undefined): string {
  if (ms == null || ms <= 0) return ""
  const total = Math.floor(ms / 1000)
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const seconds = total % 60
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`
  }
  return `${minutes}:${String(seconds).padStart(2, "0")}`
}

export function progressPercent(progress: Progress): number {
  if (!progress.duration_ms || progress.duration_ms <= 0) return 0
  return Math.min(100, Math.max(0, (progress.position_ms / progress.duration_ms) * 100))
}

/** Human-readable byte size (binary units), or "" when unknown. */
export function formatBytes(bytes: number | null | undefined): string {
  if (bytes == null || bytes <= 0) return ""
  const units = ["B", "KB", "MB", "GB", "TB"]
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }
  const digits = value >= 10 || unit === 0 ? 0 : 1
  return `${value.toFixed(digits)} ${units[unit]}`
}
