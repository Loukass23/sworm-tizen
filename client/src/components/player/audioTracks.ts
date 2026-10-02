import { languageDisplayName } from "@/lib/languages"

/** A selectable audio track exposed to the OSD. */
export interface AudioTrack {
  /** Native track index, passed back to `setSelectTrack("AUDIO", index)`. */
  index: number
  /** ISO-ish language code (`eng`, `fre`, …) when it could be determined. */
  language: string | null
  /** Human language name (`English`, …) when the code is known. */
  languageName: string | null
  /** Audio codec reported by AVPlay (`AAC`, `AC3`, …) when present. */
  codec: string | null
  /** Channel layout (`2`, `6`, …) when reported. */
  channels: string | null
  /** Display label; falls back to `Track <n>` when no language is known. */
  label: string
}

/**
 * Map native `getTotalTrackInfo()` entries onto the OSD's audio track model.
 *
 * AVPlay reports `extra_info` as an **object** carrying language/codec/channel
 * details (Samsung's AVPlay guide reads `extra_info.language` directly). Some
 * firmwares instead hand back a JSON **string** of the same shape, so both are
 * accepted. When nothing usable is present the track is labelled by its index so
 * it stays selectable.
 */
export function readAudioTracks(infos: AvPlayTrackInfo[]): AudioTrack[] {
  return infos
    .filter((info) => info.type === "AUDIO")
    .map((info) => {
      const extra = readExtraInfo(info)
      const language = extractLanguage(info, extra)
      const codec = extractString(extra.codec ?? extra.audio_codec ?? extra.audioCodec)
      const channels = extractChannels(extra)
      const languageName = language ? languageDisplayName(language) : null
      return {
        index: info.index,
        language,
        languageName,
        codec,
        channels,
        label: languageName ?? language ?? `Track ${info.index + 1}`,
      }
    })
}

/** Normalise `extra_info` into a plain object, accepting a JSON string too. */
export function readExtraInfo(info: AvPlayTrackInfo): Record<string, unknown> {
  const raw: unknown = info.extra_info
  if (raw && typeof raw === "object") return raw as Record<string, unknown>
  if (typeof raw === "string" && raw.trim()) {
    try {
      const parsed = JSON.parse(raw) as unknown
      if (parsed && typeof parsed === "object") return parsed as Record<string, unknown>
    } catch {
      // Not JSON — fall through; the plain `language` field may still help.
    }
  }
  return {}
}

function extractString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null
}

function extractLanguage(info: AvPlayTrackInfo, extra: Record<string, unknown>): string | null {
  const fromExtra =
    extractString(extra.language) ??
    extractString(extra.lang) ??
    extractString(extra.language_code)
  if (fromExtra) return fromExtra
  // Some firmwares surface the code as a top-level property.
  return extractString((info as { language?: unknown }).language)
}

function extractChannels(extra: Record<string, unknown>): string | null {
  const direct =
    extractString(extra.channels) ??
    extractString(extra.channel) ??
    extractString(extra.channel_count)
  if (direct) return direct
  const numeric = extra.channels ?? extra.channel_count
  if (typeof numeric === "number" && Number.isFinite(numeric)) return String(numeric)
  return null
}
