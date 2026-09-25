import { useCallback, useEffect, useState } from "react"
import { HomeView } from "@/components/HomeView"
import { SearchView } from "@/components/SearchView"
import { SeriesDetailView } from "@/components/SeriesDetailView"
import { PlayerScreen } from "@/components/player/PlayerScreen"
import {
  fetchCatalog,
  fetchCatalogs,
  resolveCatalogStream,
  type CatalogEntry,
  type CatalogItem,
  type Playable,
} from "@/lib/api"

type View = "home" | "search" | "detail"

/** Stable focus key for a catalog card (must match `FocusableCard`). */
function cardKey(item: CatalogItem): string {
  return `card-${item.imdb_id}`
}

export default function App() {
  const [catalogs, setCatalogs] = useState<CatalogEntry[]>([])
  const [shelves, setShelves] = useState<Record<string, CatalogItem[]>>({})
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const [reloadToken, setReloadToken] = useState(0)

  const [hero, setHero] = useState<CatalogItem | null>(null)
  const [view, setView] = useState<View>("home")
  const [detailItem, setDetailItem] = useState<CatalogItem | null>(null)
  const [detailBack, setDetailBack] = useState<View>("home")
  const [playable, setPlayable] = useState<Playable | null>(null)
  const [restoreKey, setRestoreKey] = useState<string | null>(null)

  // Movie resolution runs behind a lightweight overlay.
  const [resolvingTitle, setResolvingTitle] = useState<string | null>(null)
  const [resolveError, setResolveError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      setLoading(true)
      try {
        const entries = await fetchCatalogs()
        if (cancelled) return
        setCatalogs(entries)

        const results = await Promise.allSettled(
          entries.map((entry) => fetchCatalog(entry.media_type, entry.id)),
        )
        if (cancelled) return

        const map: Record<string, CatalogItem[]> = {}
        let hasContent = false
        entries.forEach((entry, index) => {
          const result = results[index]
          if (result.status === "fulfilled") {
            map[`${entry.media_type}/${entry.id}`] = result.value
            if (result.value.length > 0) hasContent = true
          } else {
            map[`${entry.media_type}/${entry.id}`] = []
          }
        })
        setShelves(map)
        setLoadError(entries.length > 0 && !hasContent)
      } catch {
        if (!cancelled) setLoadError(true)
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [reloadToken])

  const reload = useCallback(() => {
    setLoading(true)
    setReloadToken((token) => token + 1)
  }, [])

  const playMovie = useCallback(async (item: CatalogItem) => {
    setResolvingTitle(item.name)
    setResolveError(null)
    try {
      const resolved = await resolveCatalogStream({
        imdb_id: item.imdb_id,
        media_type: "movie",
        title: item.name,
        year: item.year,
      })
      setPlayable({
        key: item.imdb_id,
        title: item.name,
        stream_url: resolved.stream_url,
        stream: resolved.stream,
        poster_url: item.poster_url,
        backdrop_url: item.backdrop_url,
        media_id: null,
        resume: null,
      })
    } catch {
      setResolveError("No playable stream found for this title. Try another one.")
    } finally {
      setResolvingTitle(null)
    }
  }, [])

  const openItem = useCallback(
    (item: CatalogItem, from: View) => {
      setRestoreKey(cardKey(item))
      if (item.media_type === "series") {
        setDetailItem(item)
        setDetailBack(from)
        setView("detail")
      } else {
        void playMovie(item)
      }
    },
    [playMovie],
  )

  if (playable) {
    // Keyed by stream key so a new selection fully remounts the native surface.
    return <PlayerScreen key={playable.key} media={playable} onBack={() => setPlayable(null)} />
  }

  return (
    <>
      {view === "home" && (
        <HomeView
          catalogs={catalogs}
          shelves={shelves}
          hero={hero}
          loading={loading}
          loadError={loadError}
          restoreKey={restoreKey}
          onHeroChange={setHero}
          onSelect={(item) => openItem(item, "home")}
          onRetry={reload}
          onOpenSearch={() => setView("search")}
        />
      )}

      {view === "search" && (
        <SearchView onOpen={(item) => openItem(item, "search")} onBack={() => setView("home")} />
      )}

      {view === "detail" && detailItem && (
        <SeriesDetailView
          item={detailItem}
          onPlay={setPlayable}
          onBack={() => setView(detailBack)}
        />
      )}

      {resolvingTitle && (
        <div className="resolving" role="status" aria-live="polite">
          <div className="player__spinner" />
          <p className="resolving__title">{resolvingTitle}</p>
          <p className="resolving__hint">Finding the best stream…</p>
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
    </>
  )
}
