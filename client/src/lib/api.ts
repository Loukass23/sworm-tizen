const BASE_URL = import.meta.env.VITE_API_BASE_URL || '';

export type MediaKind = "movie" | "episode"

export interface Progress {
  position_ms: number
  duration_ms: number | null
  completed: boolean
}

export interface MediaSummary {
  id: number
  kind: MediaKind
  title: string
  year: number | null
  resolution: string | null
  duration_ms: number | null
  poster_url: string | null
  backdrop_url: string | null
  series_title: string | null
  season_number: number | null
  episode_number: number | null
  added_at: number
  favorite: boolean
  progress: Progress | null
}

export interface StreamMeta {
  quality: string | null
  resolution: string | null
  codec: string | null
  size_bytes: number | null
  via: string | null
  name: string | null
  description: string | null
}

export interface MediaDetail {
  id: number
  kind: MediaKind
  title: string
  year: number | null
  resolution: string | null
  duration_ms: number | null
  width: number | null
  height: number | null
  size_bytes: number
  mime_type: string
  stream_url: string
  stream?: StreamMeta | null
  poster_url: string | null
  backdrop_url: string | null
  season_number: number | null
  episode_number: number | null
  series_id: number | null
  series_title: string | null
  added_at: number
  updated_at: number
  favorite: boolean
  resume: Progress | null
}

export interface LibraryPage {
  items: MediaSummary[]
  page: number
  per_page: number
  total: number
  has_more: boolean
}

export interface LibraryQuery {
  kind?: "movie" | "series" | "anime"
  series_id?: number
  sort?: "added_at" | "updated_at" | "title" | "year" | "progress"
  order?: "asc" | "desc"
  page?: number
  per_page?: number
  q?: string
  favorite?: boolean
  progress?: "resume" | "inprogress" | "completed" | "unwatched"
}

function buildQuery(params: LibraryQuery): string {
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null) continue
    search.set(key, String(value))
  }
  const qs = search.toString()
  return qs ? `?${qs}` : ""
}

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    url: string,
  ) {
    super(`Request failed (${status}): ${url}`)
    this.name = "ApiError"
  }
}

const RETRY_ATTEMPTS = 4
const RETRY_BASE_DELAY_MS = 500

function isRetryable(error: unknown): boolean {
  if (error instanceof ApiError) {
    return error.status === 0 || error.status === 429 || error.status >= 500
  }
  return true
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms))
}

async function request<T>(url: string): Promise<T> {
  let response: Response
  try {
    response = await fetch(url, { headers: { Accept: "application/json" } })
  } catch {
    // Network-level failure (server down / offline).
    throw new ApiError(0, url)
  }
  if (!response.ok) {
    throw new ApiError(response.status, url)
  }
  return (await response.json()) as T
}

/** Retry with exponential backoff for transient/network failures. */
async function requestWithRetry<T>(url: string, attempts = RETRY_ATTEMPTS): Promise<T> {
  let lastError: unknown
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      return await request<T>(url)
    } catch (error) {
      lastError = error
      if (attempt === attempts - 1 || !isRetryable(error)) break
      await delay(RETRY_BASE_DELAY_MS * 2 ** attempt)
    }
  }
  throw lastError
}

/** POST a JSON body. Resolution is stateful/expensive, so it is not retried. */
async function requestPost<T>(url: string, body: unknown): Promise<T> {
  let response: Response
  try {
    response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body),
    })
  } catch {
    throw new ApiError(0, url)
  }
  if (!response.ok) throw new ApiError(response.status, url)
  return (await response.json()) as T
}

export function fetchLibrary(params: LibraryQuery): Promise<LibraryPage> {
  return requestWithRetry<LibraryPage>(`${BASE_URL}/api/v1/library${buildQuery(params)}`)
}

export function fetchMediaDetail(id: number): Promise<MediaDetail> {
  return requestWithRetry<MediaDetail>(`${BASE_URL}/api/v1/media/${id}`)
}

// ---------------------------------------------------------------------------
// Catalog (Cinemeta-backed discovery)
// ---------------------------------------------------------------------------

/** One dashboard shelf definition. */
export interface CatalogEntry {
  id: string
  name: string
  media_type: "movie" | "series"
}

/** A remote catalog/search result. Identified by IMDb id, not a local row. */
export interface CatalogItem {
  imdb_id: string
  media_type: "movie" | "series"
  name: string
  year: number | null
  poster_url: string | null
  backdrop_url: string | null
  description: string | null
}

/** A single episode in a series' meta. `id` is the stream target (`tt…:S:E`). */
export interface CatalogEpisode {
  id: string
  title: string
  season: number | null
  episode: number | null
  thumbnail: string | null
  overview: string | null
}

export interface CatalogDetail extends CatalogItem {
  episodes: CatalogEpisode[]
}

/**
 * A resolved item handed to the player. Catalog items carry no numeric library
 * id, so `media_id` is null and progress is not persisted for them.
 */
export interface Playable {
  /** Stable identity: `tt…` (movie) or `tt…:S:E` (episode). */
  key: string
  title: string
  stream_url: string
  stream: StreamMeta | null
  poster_url: string | null
  backdrop_url: string | null
  media_id: number | null
  resume: Progress | null
}

export async function fetchCatalogs(): Promise<CatalogEntry[]> {
  const page = await requestWithRetry<{ catalogs: CatalogEntry[] }>(`${BASE_URL}/api/v1/catalogs`)
  return page.catalogs
}

export async function fetchCatalog(mediaType: string, id: string): Promise<CatalogItem[]> {
  const page = await requestWithRetry<{ items: CatalogItem[] }>(
    `${BASE_URL}/api/v1/catalog/${mediaType}/${id}`,
  )
  return page.items
}

export async function fetchCatalogSearch(query: string): Promise<CatalogItem[]> {
  const page = await requestWithRetry<{ items: CatalogItem[] }>(
    `${BASE_URL}/api/v1/catalog/search?q=${encodeURIComponent(query)}`,
  )
  return page.items
}

export function fetchCatalogDetail(mediaType: string, imdbId: string): Promise<CatalogDetail> {
  return requestWithRetry<CatalogDetail>(
    `${BASE_URL}/api/v1/catalog/${mediaType}/${imdbId}/meta`,
  )
}

export interface ResolveInput {
  imdb_id: string
  media_type: "movie" | "series"
  season?: number | null
  episode?: number | null
  title?: string | null
  year?: number | null
}

export function resolveCatalogStream(
  input: ResolveInput,
): Promise<{ stream_url: string; stream: StreamMeta | null }> {
  return requestPost<{ stream_url: string; stream: StreamMeta | null }>(
    `${BASE_URL}/api/v1/catalog/stream`,
    input,
  )
}

/**
 * Resolve a backend-relative URL (e.g. `/media/foo.mp4`) into an absolute one.
 *
 * Tizen's `webapis.avplay.open()` strictly requires an absolute URL with a
 * scheme, so a relative stream path must be prefixed with the configured API
 * base (or, failing that, the document origin).
 */
export function toAbsoluteUrl(url: string): string {
  if (!url) return url
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(url) || url.startsWith("//")) return url

  const base =
    BASE_URL ||
    (typeof window !== "undefined" && window.location.protocol.startsWith("http")
      ? window.location.origin
      : "")

  if (!base) return url
  return `${base.replace(/\/+$/, "")}${url.startsWith("/") ? "" : "/"}${url}`
}

export interface ProgressInput {
  media_id: number
  position_ms: number
  duration_ms: number | null
  completed: boolean
}

/**
 * Persist playback position. Fire-and-forget: a failed save must never break
 * playback, so errors are swallowed.
 */
export async function savePlaybackProgress(input: ProgressInput): Promise<void> {
  try {
    await fetch(`${BASE_URL}/api/v1/playback/progress`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(input),
    })
  } catch {
    // Offline / server down — resume state is best-effort.
  }
}
