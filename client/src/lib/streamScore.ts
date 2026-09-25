import rankWasmUrl from "@/wasm/rank.wasm?url"

/**
 * Client-side release-metadata ranker backed by a WebAssembly module
 * (`modules/rank-wasm`), with a pure-JS fallback so the feature degrades
 * gracefully if the module cannot be loaded (e.g. an exotic runtime).
 *
 * The WASM module uses a trivial numeric ABI: the caller writes UTF-8 into the
 * exported linear memory at offset 0 and reads the numeric result. No
 * `wasm-bindgen` glue is required, and it needs no Samsung Emscripten toolchain
 * because Tizen 9.0's web engine is Chromium M120.
 */

interface RankExports {
  memory: WebAssembly.Memory
  release_score: (ptr: number, len: number) => number
  parse_size: (ptr: number, len: number) => number
}

interface Ranker {
  score: (text: string) => number
  parseSize: (text: string) => number
}

let instancePromise: Promise<Ranker | null> | null = null

function loadInstance(): Promise<Ranker | null> {
  if (!instancePromise) {
    instancePromise = (async () => {
      try {
        const response = await fetch(rankWasmUrl)
        const bytes = await response.arrayBuffer()
        const { instance } = await WebAssembly.instantiate(bytes, {})
        const exports = instance.exports as unknown as RankExports
        const encoder = new TextEncoder()
        const call = (fn: (ptr: number, len: number) => number, text: string) => {
          const memory = new Uint8Array(exports.memory.buffer)
          const encoded = encoder.encode(text)
          memory.set(encoded, 0)
          return fn(0, encoded.length)
        }
        return {
          score: (text) => call(exports.release_score, text),
          parseSize: (text) => Number(call(exports.parse_size, text)),
        }
      } catch {
        return null
      }
    })()
  }
  return instancePromise
}

// --- JS fallback (mirrors the WASM ranker) ------------------------------

const MAX_STREAM_BYTES = 25 * (1 << 30)

function fallbackScore(text: string): number {
  const lower = text.toLowerCase()
  for (const token of ["remux", "dts", "truehd", "true-hd"]) {
    if (lower.includes(token)) return 0
  }
  if (fallbackSize(text) > MAX_STREAM_BYTES) return 0

  const resolution = lower.includes("2160p") || lower.includes("4k") || lower.includes("uhd")
    ? 400
    : lower.includes("1080p")
      ? 300
      : lower.includes("720p")
        ? 200
        : lower.includes("480p")
          ? 100
          : 50

  let score = resolution
  for (const token of ["hevc", "h.265", "h265", "x265", "eac3", "ddp", "ac3", "dolby digital plus"]) {
    if (lower.includes(token)) score += 10
  }
  return score
}

function fallbackSize(text: string): number {
  const lower = text.toLowerCase()
  const units: Array<[string, number]> = [
    ["tb", 1 << 40],
    ["tib", 1 << 40],
    ["gb", 1 << 30],
    ["gib", 1 << 30],
    ["mb", 1 << 20],
    ["mib", 1 << 20],
    ["kb", 1 << 10],
    ["kib", 1 << 10],
  ]
  let best = 0
  const matches = lower.matchAll(/(\d+(?:\.\d+)?)\s*(tb|tib|gb|gib|mb|mib|kb|kib)/g)
  for (const match of matches) {
    const value = Number.parseFloat(match[1])
    const unit = units.find(([token]) => token === match[2])?.[1] ?? 1
    const size = Math.round(value * unit)
    if (size > best) best = size
  }
  return best
}

/** Compatibility score (0 = rejected) for a release string, via WASM. */
export async function releaseScore(text: string): Promise<number> {
  const instance = await loadInstance()
  if (instance) return instance.score(text)
  return fallbackScore(text)
}

/** Largest human-readable size in bytes for a release string, via WASM. */
export async function releaseSizeBytes(text: string): Promise<number> {
  const instance = await loadInstance()
  if (instance) return instance.parseSize(text)
  return fallbackSize(text)
}
