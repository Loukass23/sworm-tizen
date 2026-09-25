import { useCallback, useEffect, useRef, useState } from "react"
import { setFocus, useBackKey, useFocusable, useScopeLayout } from "@/lib/navigation"
import { catalogFocusKey } from "@/lib/keys"
import { Shelf } from "./Shelf"
import { OfflineState } from "./OfflineState"
import {
  fetchLibrary,
  fetchMediaDetail,
  playableFromDetail,
  type CatalogItem,
  type MediaSummary,
  type Playable,
} from "@/lib/api"

interface LibraryViewProps {
  onPlay: (playable: Playable) => void
  onBack: () => void
}

const BACK_KEY = "library-back"

function toDisplay(item: MediaSummary): CatalogItem {
  return {
    imdb_id: `lib-${item.id}`,
    media_type: item.kind === "episode" ? "series" : "movie",
    name: item.series_title ?? item.title,
    year: item.year,
    poster_url: item.poster_url,
    backdrop_url: item.backdrop_url,
    description: null,
  }
}

/**
 * Local (scanner-backed) library as a separate screen, reachable from the home
 * nav row. Reuses the same `Shelf`/`CatalogItem` cards as the catalog dashboard;
 * selection resolves the numeric `media_items` row and hands a `Playable` back up.
 */
export function LibraryView({ onPlay, onBack }: LibraryViewProps) {
  const [shelves, setShelves] = useState<Array<{ title: string; items: CatalogItem[] }>>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const [resolving, setResolving] = useState(false)
  const [resolveError, setResolveError] = useState<string | null>(null)
  const byId = useRef<Map<string, MediaSummary>>(new Map())

  useEffect(() => {
    let cancelled = false
    void (async () => {
      const results = await Promise.allSettled([
        fetchLibrary({ progress: "resume", sort: "progress", per_page: 20 }),
        fetchLibrary({ kind: "movie", sort: "added_at", per_page: 30 }),
        fetchLibrary({ kind: "series", sort: "added_at", per_page: 30 }),
        fetchLibrary({ kind: "anime", sort: "added_at", per_page: 30 }),
      ])
      if (cancelled) return

      const [resume, movies, series, anime] = results.map((r) =>
        r.status === "fulfilled" ? r.value.items : [],
      )
      const next: Array<{ title: string; items: CatalogItem[] }> = []
      const push = (title: string, items: MediaSummary[]) => {
        if (items.length === 0) return
        next.push({
          title,
          items: items.map((item) => {
            byId.current.set(`lib-${item.id}`, item)
            return toDisplay(item)
          }),
        })
      }
      push("Continue Watching", resume)
      push("Movies", movies)
      push("Series", series)
      push("Anime", anime)

      setShelves(next)
      setLoadError(next.length === 0)
      setLoading(false)
    })()
    return () => {
      cancelled = true
    }
  }, [])

  const rows = [
    [BACK_KEY],
    ...shelves.map((shelf) => shelf.items.map(catalogFocusKey)),
  ]
  useScopeLayout("root", !loadError ? { mode: "grid", rows } : { mode: "auto" })

  const firstKey = shelves[0]?.items[0] ? catalogFocusKey(shelves[0].items[0]) : BACK_KEY
  useEffect(() => {
    void setFocus(firstKey)
  }, [firstKey])

  useBackKey(onBack)

  const openItem = useCallback(
    async (item: CatalogItem) => {
      const summary = byId.current.get(item.imdb_id)
      if (!summary) return
      setResolving(true)
      setResolveError(null)
      try {
        const detail = await fetchMediaDetail(summary.id)
        onPlay(playableFromDetail(detail))
      } catch {
        setResolveError("Could not load this title.")
      } finally {
        setResolving(false)
      }
    },
    [onPlay],
  )

  return (
    <div className="library">
      <div className="library__head">
        <h1 className="library__title">Library</h1>
      </div>
      <div className="library__body">
        {loadError && !loading ? (
          <OfflineState onRetry={onBack} />
        ) : loading && shelves.length === 0 ? (
          <p className="library__status">Loading library…</p>
        ) : (
          <>
            <nav className="home__nav" aria-label="Library navigation">
              <BackButton onSelect={onBack} />
            </nav>
            {shelves.map((shelf) => (
              <Shelf
                key={shelf.title}
                title={shelf.title}
                items={shelf.items}
                onFocusItem={() => undefined}
                onSelect={(item) => void openItem(item)}
              />
            ))}
            {shelves.length === 0 && (
              <p className="library__status">No media found. Add files to the media root and rescan.</p>
            )}
          </>
        )}
      </div>

      {resolving && (
        <div className="resolving" role="status" aria-live="polite">
          <div className="player__spinner" />
          <p className="resolving__title">Opening title…</p>
        </div>
      )}
      {resolveError && (
        <div className="resolving resolving--error" role="alert">
          <p className="resolving__title">{resolveError}</p>
          <button
            type="button"
            className="player__btn tv-focusable"
            data-focused="true"
            onClick={() => setResolveError(null)}
          >
            Back
          </button>
        </div>
      )}
    </div>
  )
}

function BackButton({ onSelect }: { onSelect: () => void }) {
  const { ref, focused } = useFocusable({
    focusKey: BACK_KEY,
    onEnterPress: onSelect,
    accessibilityLabel: "Back",
  })
  return (
    <button
      ref={ref}
      type="button"
      data-focused={focused}
      className="nav-chip tv-focusable"
      aria-label="Back"
      onClick={onSelect}
    >
      Back
    </button>
  )
}
