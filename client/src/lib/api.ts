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
  /** Title-level watched flag (derived from completed playback). */
  watched: boolean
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
  /** Title-level watched flag (derived from completed playback). */
  watched: boolean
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

/** PUT a JSON body. Used by the settings sync store. */
async function requestPut<T>(url: string, body: unknown): Promise<T> {
  let response: Response
  try {
    response = await fetch(url, {
      method: "PUT",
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

/** Map a local-library detail onto the unified `Playable` shape. */
export function playableFromDetail(detail: MediaDetail): Playable {
  const title =
    detail.kind === "episode" && detail.series_title
      ? `${detail.series_title} · S${detail.season_number ?? "?"} E${detail.episode_number ?? "?"}`
      : detail.title
  // Episodes resolve by series title (the backend searches metadata by title).
  const lookupTitle =
    detail.kind === "episode" && detail.series_title ? detail.series_title : detail.title
  return {
    key: `media:${detail.id}`,
    title,
    stream_url: detail.stream_url,
    stream: detail.stream ?? null,
    poster_url: detail.poster_url,
    backdrop_url: detail.backdrop_url,
    media_id: detail.id,
    resume: detail.resume,
    catalog: null,
    target: {
      title: lookupTitle,
      year: detail.year,
      media_type: detail.kind === "episode" ? "series" : "movie",
      season: detail.season_number,
      episode: detail.episode_number,
      imdb_id: null,
    },
  }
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
  /** IMDb rating (e.g. 8.8) when the metadata addon reports one. */
  rating?: number | null
  /** Genre labels for the card / detail badges. */
  genres?: string[]
  /** Title-level watched flag (present on catalog/search/continue rows). */
  watched?: boolean
  /** Local favorite flag (present on catalog/search/continue rows). */
  favorite?: boolean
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

export interface CastMember {
  id?: number
  name: string
  character?: string
  profile_url?: string | null
}

export interface CatalogDetail extends CatalogItem {
  episodes: CatalogEpisode[]
  /** Top-billed cast, used for the detail page's cast line. */
  cast?: string[]
  /** Enriched cast with character names and profile photos. */
  rich_cast?: CastMember[]
  /** TMDB rating when available. */
  tmdb_rating?: number | null
  /** Human runtime label (e.g. `136 min`) when available. */
  runtime?: string | null
}

/** A catalog item with in-progress playback, for the Continue Watching row. */
export interface CatalogContinueItem extends CatalogItem {
  key: string
  season: number | null
  episode: number | null
  progress: Progress
}

/** Identity needed to persist progress for a catalog item. */
export interface CatalogProgressTarget {
  imdb_id: string
  media_type: "movie" | "series"
  title: string
  poster_url: string | null
  backdrop_url: string | null
  year: number | null
  season: number | null
  episode: number | null
}

export interface CatalogStreamResult {
  stream_url: string
  stream: StreamMeta | null
  resume: Progress | null
}

/**
 * A resolved item handed to the player. Catalog items carry no numeric library
 * id, so `media_id` is null and progress is persisted via `catalog`.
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
  catalog: CatalogProgressTarget | null
  /**
   * Stream-resolution target for the picker. Catalog items can derive this from
   * `catalog`; library items carry it directly (built from the media detail).
   */
  target?: PlayableTarget | null
}

/** Identity needed to resolve a ranked list of stream candidates. */
export interface PlayableTarget {
  title: string
  year: number | null
  media_type: "movie" | "series"
  season: number | null
  episode: number | null
  imdb_id: string | null
}

export interface CandidatesInput {
  title?: string | null
  year?: number | null
  media_type: "movie" | "series"
  season?: number | null
  episode?: number | null
  imdb_id?: string | null
}

/** One ranked, playable stream candidate for the stream picker. */
export interface StreamCandidate {
  url: string
  name: string | null
  description: string | null
  quality: string | null
  via: string
}

/** Fetch the ranked candidate list for a target (best-first). */
export async function fetchStreamCandidates(
  input: CandidatesInput,
): Promise<StreamCandidate[]> {
  const result = await requestPost<{ streams: StreamCandidate[] }>(
    `${BASE_URL}/api/v1/streams/candidates`,
    input,
  )
  return result.streams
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

export function resolveCatalogStream(input: ResolveInput): Promise<CatalogStreamResult> {
  return requestPost<CatalogStreamResult>(`${BASE_URL}/api/v1/catalog/stream`, input)
}

/** In-progress catalog items, newest first (Continue Watching). */
export async function fetchCatalogContinue(limit = 20): Promise<CatalogContinueItem[]> {
  const page = await requestWithRetry<{ items: CatalogContinueItem[] }>(
    `${BASE_URL}/api/v1/catalog/continue?limit=${limit}`,
  )
  return page.items
}

/**
 * Persist catalog watch progress. Fire-and-forget: a failed save must never
 * break playback.
 */
export async function saveCatalogProgress(
  target: CatalogProgressTarget,
  positionMs: number,
  durationMs: number | null,
  completed: boolean,
): Promise<void> {
  try {
    await requestPost(`${BASE_URL}/api/v1/catalog/progress`, {
      ...target,
      position_ms: positionMs,
      duration_ms: durationMs,
      completed,
    })
  } catch {
    // Offline / server down — resume state is best-effort.
  }
}

// ---------------------------------------------------------------------------
// Tracking (watchlist + scrobble sync)
// ---------------------------------------------------------------------------

export interface TrackingStatus {
  provider: string
  label: string
  configured: boolean
  connected: boolean
  user: string | null
}

export interface TrackingPin {
  user_code: string
  verification_url: string
  expires_in: number
  interval: number
}

export interface TrackingWatchlistItem {
  imdb_id: string
  media_type: "movie" | "series"
  name: string
  poster_url: string | null
}

export interface ScrobbleInput {
  action: "start" | "pause" | "stop"
  imdb_id: string
  media_type: "movie" | "series"
  season: number | null
  episode: number | null
  position_ms: number
  duration_ms: number | null
  completed: boolean
}

/** Identity for a tracker watchlist / watched mutation. */
export interface TrackingItem {
  imdb_id: string
  media_type: "movie" | "series"
  title: string
  year?: number | null
  season?: number | null
  episode?: number | null
}

export function fetchTrackingStatus(): Promise<TrackingStatus> {
  return requestWithRetry<TrackingStatus>(`${BASE_URL}/api/v1/tracking/status`)
}

export function trackingConnect(): Promise<TrackingPin> {
  return requestPost<TrackingPin>(`${BASE_URL}/api/v1/tracking/connect`, {})
}

export function trackingPoll(): Promise<{ connected: boolean; pending?: boolean }> {
  return requestPost<{ connected: boolean; pending?: boolean }>(
    `${BASE_URL}/api/v1/tracking/poll`,
    {},
  )
}

export async function trackingDisconnect(): Promise<void> {
  try {
    await requestPost(`${BASE_URL}/api/v1/tracking/disconnect`, {})
  } catch {
    // best-effort
  }
}

/** Fire-and-forget scrobble; never blocks or disturbs playback. */
export async function trackingScrobble(input: ScrobbleInput): Promise<void> {
  try {
    await requestPost(`${BASE_URL}/api/v1/tracking/scrobble`, input)
  } catch {
    // offline / disconnected — ignore
  }
}

export async function fetchTrackingWatchlist(limit = 50): Promise<TrackingWatchlistItem[]> {
  try {
    const page = await requestWithRetry<{ items: TrackingWatchlistItem[] }>(
      `${BASE_URL}/api/v1/tracking/watchlist?limit=${limit}`,
    )
    return page.items
  } catch {
    return []
  }
}

/** Add an item to the tracker watchlist. Fire-and-forget. */
export async function trackingAddToWatchlist(item: TrackingItem): Promise<void> {
  try {
    await requestPost(`${BASE_URL}/api/v1/tracking/watchlist/add`, item)
  } catch {
    // offline / disconnected — ignore
  }
}

/** Remove an item from the tracker watchlist. Fire-and-forget. */
export async function trackingRemoveFromWatchlist(item: TrackingItem): Promise<void> {
  try {
    await requestPost(`${BASE_URL}/api/v1/tracking/watchlist/remove`, item)
  } catch {
    // offline / disconnected — ignore
  }
}

/** Push a watched / unwatched transition to the tracker. Fire-and-forget. */
export async function trackingMarkWatched(item: TrackingItem, watched: boolean): Promise<void> {
  try {
    await requestPost(`${BASE_URL}/api/v1/tracking/watched`, { ...item, watched })
  } catch {
    // offline / disconnected — ignore
  }
}

// ---------------------------------------------------------------------------
// Watched / favorite (local state)
// ---------------------------------------------------------------------------

/** Catalog identity for a watched/favorite mutation. */
export interface CatalogToggleTarget {
  imdb_id: string
  media_type: "movie" | "series"
  title: string
  poster_url?: string | null
  backdrop_url?: string | null
  year?: number | null
}

/**
 * Set a catalog item's title-level watched flag. The backend also pushes the
 * change to the tracker provider and removes the title (and, for a series, its
 * episodes) from Continue Watching. Fire-and-forget.
 */
export async function saveCatalogWatched(
  target: CatalogToggleTarget,
  watched: boolean,
): Promise<void> {
  try {
    await requestPost(`${BASE_URL}/api/v1/catalog/watched`, { ...target, watched })
  } catch {
    // offline / server down — best-effort
  }
}

/** Toggle a catalog item's favorite flag. Fire-and-forget. */
export async function saveCatalogFavorite(
  target: CatalogToggleTarget,
  favorite: boolean,
): Promise<void> {
  try {
    await requestPost(`${BASE_URL}/api/v1/catalog/favorite`, { ...target, favorite })
  } catch {
    // best-effort
  }
}

/** Set a local library item's watched flag. Fire-and-forget. */
export async function saveMediaWatched(mediaId: number, watched: boolean): Promise<void> {
  try {
    await requestPost(`${BASE_URL}/api/v1/media/${mediaId}/watched`, { watched })
  } catch {
    // best-effort
  }
}

/** Toggle a local library item's favorite flag. Fire-and-forget. */
export async function saveMediaFavorite(mediaId: number, favorite: boolean): Promise<void> {
  try {
    await requestPost(`${BASE_URL}/api/v1/media/${mediaId}/favorite`, { favorite })
  } catch {
    // best-effort
  }
}

// ---------------------------------------------------------------------------
// Anime (Jikan)
// ---------------------------------------------------------------------------

/** One Jikan anime record. */
export interface AnimeItem {
  source: string
  external_id: string
  title: string
  synopsis: string | null
  poster_url: string | null
  episodes: number | null
  status: string | null
  year: number | null
  /** Local favorite flag (keyed `mal-<external_id>`). */
  favorite?: boolean
}

/** A named rail of anime for the Anime room. */
export interface AnimeRail {
  id: string
  title: string
  items: AnimeItem[]
}

/** Jikan-backed browse rails for the Anime room. */
export async function fetchAnimeBrowse(): Promise<AnimeRail[]> {
  const page = await requestWithRetry<{ rails: AnimeRail[] }>(`${BASE_URL}/api/v1/anime/browse`)
  return page.rails
}

export function fetchAnimeDetails(malId: string): Promise<AnimeItem> {
  return requestWithRetry<AnimeItem>(`${BASE_URL}/api/v1/anime/${malId}`)
}

/** Map a Jikan anime record onto the shared card model (`mal-<id>` identity). */
export function animeToCatalogItem(item: AnimeItem): CatalogItem {
  return {
    imdb_id: `mal-${item.external_id}`,
    media_type: "series",
    name: item.title,
    year: item.year,
    poster_url: item.poster_url,
    backdrop_url: item.poster_url,
    description: item.synopsis,
    favorite: item.favorite ?? false,
  }
}

// ---------------------------------------------------------------------------
// Providers / sources + library maintenance (Settings room)
// ---------------------------------------------------------------------------

/** One configured Stremio addon base URL. */
export interface ProviderSource {
  url: string
  host: string
  name?: string
}

/** Read-only summary of the configured stream sources (secrets omitted). */
export interface ProvidersInfo {
  addons: ProviderSource[]
  torbox_configured: boolean
}

/** Configured stream sources, summarised for the Settings room. */
export function fetchProviders(): Promise<ProvidersInfo> {
  return requestWithRetry<ProvidersInfo>(`${BASE_URL}/api/v1/providers`)
}

export interface HarborDetectedFile {
  name: string
  size: number
  exported_at: string | null
}

export interface HarborImportStats {
  settings: number
  addons: number
  favorites: number
  resume: number
  watchlist: number
  api_keys: number
  tracking_sessions: number
  metadata_cache: number
}

export interface HarborImportResponse {
  success: boolean
  imported: HarborImportStats
}

/** Scan for available .harbx backup files on the server. */
export function detectHarborBackups(): Promise<{ files: HarborDetectedFile[] }> {
  return requestWithRetry<{ files: HarborDetectedFile[] }>(`${BASE_URL}/api/v1/harbor/detect`)
}

/** Import a Harbor backup by filename or raw JSON payload. */
export function importHarborBackup(params: {
  filename?: string | null
  raw_json?: string | null
}): Promise<HarborImportResponse> {
  return requestPost<HarborImportResponse>(`${BASE_URL}/api/v1/harbor/import`, params)
}

/** Export current settings as a .harbx JSON backup. */
export function exportHarborBackup(): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>(`${BASE_URL}/api/v1/harbor/export`)
}

/**
 * Fetch the synced client preferences (theme preset, key bindings, UI prefs).
 * The backend is the sync point shared by every device pointed at this server.
 */
export function fetchAppSettings(): Promise<Record<string, string>> {
  return requestWithRetry<{ settings: Record<string, string> }>(
    `${BASE_URL}/api/v1/settings`,
  ).then((payload) => payload.settings ?? {})
}

/** Persist client preferences to the server (upsert). */
export async function saveAppSettings(
  settings: Record<string, string>,
): Promise<Record<string, string>> {
  const payload = await requestPut<{ settings: Record<string, string> }>(
    `${BASE_URL}/api/v1/settings`,
    settings,
  )
  return payload.settings ?? {}
}

/** Absolute backend base URL (an empty base falls back to the document origin). */
export function apiBaseUrl(): string {
  if (BASE_URL) return BASE_URL
  if (typeof window !== "undefined" && window.location.protocol.startsWith("http")) {
    return window.location.origin
  }
  return ""
}

/** Build a WebSocket URL for a backend path (e.g. `/api/remote`). */
export function apiWebSocketUrl(path: string): string {
  const origin = apiBaseUrl() || "http://127.0.0.1:8080"
  return origin.replace(/^http/, "ws") + path
}

/** Open a companion-remote room and return its pairing code. */
export async function createRemoteRoom(): Promise<string> {
  const payload = await requestPost<{ code: string }>(`${BASE_URL}/api/v1/remote/room`, {})
  return payload.code
}

/** Absolute URL of the phone remote page. */
export function remotePageUrl(): string {
  return (apiBaseUrl() || "http://127.0.0.1:8080") + "/remote"
}

/** Trigger a library rescan. Fire-and-forget: a failure must not break the UI. */
export async function triggerScan(): Promise<void> {
  try {
    await requestPost(`${BASE_URL}/api/v1/scan`, {})
  } catch {
    // Offline / server down — the periodic watcher will pick it up.
  }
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
