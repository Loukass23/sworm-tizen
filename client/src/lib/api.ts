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
  series_title: string | null
  season_number: number | null
  episode_number: number | null
  added_at: number
  favorite: boolean
  progress: Progress | null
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

async function request<T>(url: string): Promise<T> {
  const response = await fetch(url, { headers: { Accept: "application/json" } })
  if (!response.ok) {
    throw new Error(`Request failed (${response.status}): ${url}`)
  }
  return (await response.json()) as T
}

export function fetchLibrary(params: LibraryQuery): Promise<LibraryPage> {
  return request<LibraryPage>(`${BASE_URL}/api/v1/library${buildQuery(params)}`)
}

export function fetchMediaDetail(id: number): Promise<MediaDetail> {
  return request<MediaDetail>(`${BASE_URL}/api/v1/media/${id}`)
}
