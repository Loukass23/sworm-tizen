import rankWasmUrl from "@/wasm/rank.wasm?url"

/**
 * On-device stream ranking engine backed by WebAssembly (`modules/rank-wasm`,
 * ported from `harbor-core`). Exposes the parse -> trust -> score -> rank
 * pipeline over a dependency-free JSON ABI so the server (`swormharbor-rank-wasm`
 * rlib) and the browser run identical logic.
 *
 * The WASM module uses a dependency-free JSON ABI: the caller writes a UTF-8
 * JSON request into the exported linear memory (via `swormharbor_alloc`), invokes an
 * export, then reads a length-prefixed JSON response. No `wasm-bindgen` glue is
 * required, so it builds with a plain `wasm32-unknown-unknown` target.
 *
 * The host must supply the `env.swormharbor_now_ms` import (the module has no clock).
 */

// ---------------------------------------------------------------------------
// Input types (mirror harbor-core's `Stream` / options; camelCase on the wire)
// ---------------------------------------------------------------------------

/** A raw addon `Stream`, before parsing. Unknown keys are preserved. */
export interface RawStream {
  name?: string
  title?: string
  description?: string
  infoHash?: string
  fileIdx?: number
  url?: string
  ytId?: string
  externalUrl?: string
  behaviorHints?: Record<string, unknown>
  sources?: string[]
  availability?: number
  addonId?: string
  addonName?: string
  addonPriority?: number
  addonReturnIdx?: number
  subtitles?: unknown[]
  contributors?: unknown[]
  [key: string]: unknown
}

export interface TrustOptions {
  kind?: string
  expectedTitle?: string
  expectedYear?: number
  expectedSeason?: number
  expectedEpisode?: number
  releaseDate?: string
  allowSeasonPacks?: boolean
  allowCam?: boolean
  allowSizeOutliers?: boolean
  strict?: boolean
  disabled?: boolean
  preferredLanguages?: string[]
  preferredAudioLangs?: string[]
  requirePreferredLanguage?: boolean
  isAnime?: boolean
}

export interface ScoreOptions {
  activeDebrids?: string[]
  preferredLanguages?: string[]
  releaseDate?: string
  mediaKind?: string
  runtimeMinutes?: number
  inTheaters?: boolean
  respectAddonOrder?: boolean
  preferredReleaseGroup?: string
  bandwidthMbps?: number
  preferSingleAudioTrack?: boolean
  preferAddonId?: string
}

// ---------------------------------------------------------------------------
// Output types (flat — `ScoredStream`/`ParsedStream` use serde `flatten`)
// ---------------------------------------------------------------------------

export type Resolution = "4K" | "1080p" | "720p" | "480p" | "SD"

export type Tier = "4K_DV" | "4K_HDR" | "4K" | "1080p_HDR" | "1080p" | "720p" | "SD" | "ROUGH"

export interface ParsedStream extends RawStream {
  parsedTitle: string
  episodeTitle?: string
  resolution: Resolution
  hdrFormat?: string
  codec: string
  source: string
  audio: { codec: string; channels: number; bitDepth?: number }
  audioLanguages: string[]
  size?: number
  seeders?: number
  cached: Record<string, boolean>
  inLibrary: Record<string, boolean>
  container?: string
  releaseGroup?: string
  releaseGroupNormalized?: string
  remux: boolean
  edition?: string
  year?: number
  yearRange?: [number, number]
  season?: number
  episode?: number
  seasonPack: boolean
  discIndex?: number
  repackIteration: number
  proper: boolean
  hardcoded: boolean
  animeHash?: string
  scamScore: number
}

export interface ScoreReason {
  signal: string
  delta: number
}

export interface ScoredStream extends ParsedStream {
  score: number
  reasons: ScoreReason[]
  tier: Tier
}

export interface RankedPicker {
  primary: ScoredStream | null
  byTier: Record<string, ScoredStream>
  all: ScoredStream[]
}

export interface Rejection {
  stream: ParsedStream
  reason: string
}

export interface TrustResult {
  keep: ParsedStream[]
  rejected: Rejection[]
}

export interface CorpusStats {
  daysSinceRelease?: number
  trustedTrackedFraction: number
  theaterCaptureFraction: number
  webishFraction: number
  trustedTrackedCount: number
  medianSize?: number
  p90Size?: number
  p10Seeders?: number
  p90Seeders?: number
}

export interface PipelineResult {
  picker: RankedPicker
  rejected: Rejection[]
}

// ---------------------------------------------------------------------------
// WASM instance + raw ABI plumbing
// ---------------------------------------------------------------------------

interface RankExports {
  memory: WebAssembly.Memory
  swormharbor_alloc: (len: number) => number
  swormharbor_dealloc: (ptr: number, len: number) => void
  swormharbor_parse_streams: (ptr: number, len: number) => number
  swormharbor_apply_trust: (ptr: number, len: number) => number
  swormharbor_compute_corpus_stats: (ptr: number, len: number) => number
  swormharbor_score_stream: (ptr: number, len: number) => number
  swormharbor_run_pipeline: (ptr: number, len: number) => number
}

interface Envelope<T> {
  ok: boolean
  value?: T
  error?: string
}

const encoder = new TextEncoder()
const decoder = new TextDecoder()

let instancePromise: Promise<RankExports | null> | null = null

function loadInstance(): Promise<RankExports | null> {
  if (!instancePromise) {
    instancePromise = (async () => {
      try {
        const response = await fetch(rankWasmUrl)
        const bytes = await response.arrayBuffer()
        const { instance } = await WebAssembly.instantiate(bytes, {
          // The module has no clock on `wasm32-unknown-unknown`; supply it here.
          env: { swormharbor_now_ms: () => Date.now() },
        })
        return instance.exports as unknown as RankExports
      } catch {
        return null
      }
    })()
  }
  return instancePromise
}

/** Marshal a JSON request through an export and unwrap the response envelope. */
function callJson<T>(
  exports: RankExports,
  fn: (ptr: number, len: number) => number,
  payload: unknown,
): T {
  const encoded = encoder.encode(JSON.stringify(payload))
  const allocLen = Math.max(encoded.length, 1)
  const inPtr = exports.swormharbor_alloc(allocLen)
  new Uint8Array(exports.memory.buffer, inPtr, encoded.length).set(encoded)
  const outPtr = fn(inPtr, encoded.length)
  exports.swormharbor_dealloc(inPtr, allocLen)

  // Response frame: u32_le(payload_len) || payload. Re-read the buffer after
  // every call because wasm memory may have grown (detaching prior views).
  const outLen = new DataView(exports.memory.buffer, outPtr, 4).getUint32(0, true)
  const text = decoder.decode(new Uint8Array(exports.memory.buffer, outPtr + 4, outLen))
  exports.swormharbor_dealloc(outPtr, outLen + 4)

  const envelope = JSON.parse(text) as Envelope<T>
  if (!envelope.ok) throw new Error(envelope.error ?? "rank-wasm error")
  return envelope.value as T
}

async function requireInstance(): Promise<RankExports> {
  const exports = await loadInstance()
  if (!exports) throw new Error("rank-wasm module unavailable")
  return exports
}

// ---------------------------------------------------------------------------
// Pipeline API (parse -> trust -> score -> rank)
// ---------------------------------------------------------------------------

/** Parse raw addon streams into parsed streams (resolution, codec, size, …). */
export async function parseStreams(streams: RawStream[]): Promise<ParsedStream[]> {
  const exports = await requireInstance()
  return callJson<ParsedStream[]>(exports, exports.swormharbor_parse_streams, streams)
}

/** Filter parsed streams through the trust (scam) gate. */
export async function applyTrust(
  streams: ParsedStream[],
  opts: TrustOptions = {},
): Promise<TrustResult> {
  const exports = await requireInstance()
  return callJson<TrustResult>(exports, exports.swormharbor_apply_trust, { streams, opts })
}

/** Compute corpus-wide statistics needed to score individual streams. */
export async function computeCorpusStats(
  streams: ParsedStream[],
  opts: ScoreOptions = {},
): Promise<CorpusStats> {
  const exports = await requireInstance()
  return callJson<CorpusStats>(exports, exports.swormharbor_compute_corpus_stats, { streams, opts })
}

/** Score one parsed stream given options + optional corpus stats. */
export async function scoreStream(
  parsed: ParsedStream,
  opts: ScoreOptions = {},
  corpus?: CorpusStats,
): Promise<ScoredStream> {
  const exports = await requireInstance()
  return callJson<ScoredStream>(exports, exports.swormharbor_score_stream, { parsed, opts, corpus })
}

/**
 * One-shot pipeline: parse + trust + score + rank + pick. Pass raw addon
 * streams in, get a ranked picker (with `primary`, `byTier` and `all`) plus the
 * list of trust-rejected streams out — all off the UI thread.
 */
export async function rankStreams(
  streams: RawStream[],
  opts: { trust?: TrustOptions; score?: ScoreOptions } = {},
): Promise<PipelineResult> {
  const exports = await requireInstance()
  return callJson<PipelineResult>(exports, exports.swormharbor_run_pipeline, {
    streams,
    trustOpts: opts.trust ?? {},
    scoreOpts: opts.score ?? {},
  })
}

/** Whether the WebAssembly ranker loaded successfully. */
export async function isRankWasmAvailable(): Promise<boolean> {
  return (await loadInstance()) != null
}


