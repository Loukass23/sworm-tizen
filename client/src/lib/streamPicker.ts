import type { StreamCandidate } from "@/lib/api"
import type { ScoredStream } from "@/lib/streamScore"
import { languageDisplayName } from "@/lib/languages"

/**
 * A single row in the stream picker. Deliberately decoupled from the ranker so
 * the picker still renders when the WebAssembly module is unavailable.
 */
export interface PickableStream {
  url: string
  title: string
  meta: string
  tier: string | null
  score: number | null
}

function formatBytes(bytes?: number): string | null {
  if (!bytes || bytes <= 0) return null
  const gb = bytes / (1 << 30)
  if (gb >= 1) return `${gb.toFixed(1)} GB`
  return `${Math.round(bytes / (1 << 20))} MB`
}

/** Map a WASM-ranked stream onto a picker row. */
export function pickableFromScored(stream: ScoredStream): PickableStream {
  const parts: string[] = [stream.resolution, stream.source, stream.codec].filter(
    (part): part is string => Boolean(part) && part !== "Other",
  )
  const audio = stream.audio?.codec
  if (audio && audio !== "Other") parts.push(audio)
  const languages = (stream.audioLanguages ?? [])
    .map((code) => languageDisplayName(code))
    .filter((name, index, all) => name && all.indexOf(name) === index)
  if (languages.length > 0) parts.push(languages.join("/"))
  const size = formatBytes(stream.size)
  if (size) parts.push(size)
  if (stream.addonName) parts.push(stream.addonName)

  return {
    url: stream.url ?? "",
    title: stream.parsedTitle || stream.name || "Stream",
    meta: parts.join(" · "),
    tier: stream.tier,
    score: stream.score,
  }
}

/** Map an unranked candidate onto a picker row (fallback when WASM is absent). */
export function pickableFromCandidate(candidate: StreamCandidate): PickableStream {
  return {
    url: candidate.url,
    title: candidate.description ?? candidate.name ?? "Stream",
    meta: [candidate.quality, candidate.via].filter(Boolean).join(" · "),
    tier: null,
    score: null,
  }
}
