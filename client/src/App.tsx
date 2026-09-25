import { useCallback, useEffect, useState } from "react"
import { HomeView } from "@/components/HomeView"
import { SearchView } from "@/components/SearchView"
import { SeriesDetailView } from "@/components/SeriesDetailView"
import { LibraryView } from "@/components/LibraryView"
import { SimklView } from "@/components/SimklView"
import { PlayerScreen } from "@/components/player/PlayerScreen"
import {
  fetchCatalog,
  fetchCatalogContinue,
  fetchCatalogDetail,
  fetchCatalogs,
  fetchMediaDetail,
  fetchSimklWatchlist,
  playableFromDetail,
  resolveCatalogStream,
  type CatalogContinueItem,
  type CatalogEntry,
  type CatalogItem,
  type CatalogProgressTarget,
  type Playable,
} from "@/lib/api"
import { onDeepLink } from "@/services/tizenDeepLink"

type View = "home" | "search" | "detail" | "library" | "simkl"

/** Stable focus key for a catalog card (must match `FocusableCard`). */
function cardKey(item: CatalogItem): string {
  return `card-${item.imdb_id}`
}

/** Catalog progress target for a movie (no season/episode). */
function movieTarget(item: CatalogItem): CatalogProgressTarget {
  return {
    imdb_id: item.imdb_id,
    media_type: "movie",
    title: item.name,
    poster_url: item.poster_url,
    backdrop_url: item.backdrop_url,
    year: item.year,
    season: null,
    episode: null,
  }
}

/** Catalog progress target for a continue-watching entry. */
function continueTarget(item: CatalogContinueItem): CatalogProgressTarget {
  return {
    imdb_id: item.imdb_id,
    media_type: item.media_type,
    title: item.name,
    poster_url: item.poster_url,
    backdrop_url: item.backdrop_url,
    year: item.year,
    season: item.season,
    episode: item.episode,
  }
}

export default function App() {
  const [catalogs, setCatalogs] = useState<CatalogEntry[]>([])
  const [shelves, setShelves] = useState<Record<string, CatalogItem[]>>({})
  const [continueWatching, setContinueWatching] = useState<CatalogContinueItem[]>([])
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

  // Simkl watchlist (empty unless connected) + a refresh token for the connect flow.
  const [simklWatchlist, setSimklWatchlist] = useState<CatalogItem[]>([])
  const [simklToken, setSimklToken] = useState(0)

  useEffect(() => {
    let cancelled = false
    void fetchSimklWatchlist().then((items) => {
      if (cancelled) return
      setSimklWatchlist(
        items.map((item) => ({
          imdb_id: item.imdb_id,
          media_type: item.media_type,
          name: item.name,
          year: null,
          poster_url: item.poster_url,
          backdrop_url: null,
          description: null,
        })),
      )
    })
    return () => {
      cancelled = true
    }
  }, [simklToken])

  const refreshSimkl = useCallback(() => setSimklToken((token) => token + 1), [])

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      setLoading(true)
      try {
        const entries = await fetchCatalogs()
        if (cancelled) return
        setCatalogs(entries)

        const results = await Promise.allSettled([
          fetchCatalogContinue(),
          ...entries.map((entry) => fetchCatalog(entry.media_type, entry.id)),
        ])
        if (cancelled) return

        const continueResult = results[0]
        if (continueResult.status === "fulfilled") {
          setContinueWatching(continueResult.value)
        }

        const map: Record<string, CatalogItem[]> = {}
        let hasContent = false
        entries.forEach((entry, index) => {
          const result = results[index + 1]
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

  const launch = useCallback(
    (target: CatalogProgressTarget, key: string, title: string) => {
      setResolvingTitle(title)
      setResolveError(null)
      void (async () => {
        try {
          const resolved = await resolveCatalogStream({
            imdb_id: target.imdb_id,
            media_type: target.media_type,
            season: target.season,
            episode: target.episode,
            title: target.title,
            year: target.year,
          })
          setPlayable({
            key,
            title,
            stream_url: resolved.stream_url,
            stream: resolved.stream,
            poster_url: target.poster_url,
            backdrop_url: target.backdrop_url,
            media_id: null,
            resume: resolved.resume,
            catalog: target,
          })
        } catch {
          setResolveError("No playable stream found for this title. Try another one.")
        } finally {
          setResolvingTitle(null)
        }
      })()
    },
    [],
  )

  const playMovie = useCallback(
    (item: CatalogItem) => launch(movieTarget(item), item.imdb_id, item.name),
    [launch],
  )

  const playContinue = useCallback(
    (item: CatalogContinueItem) => launch(continueTarget(item), item.key, item.name),
    [launch],
  )

  // Continue-watching entries are keyed by their unique target id so two episodes
  // of the same series never collide as cards. The display list is re-keyed on the
  // target id so `openItem` can resolve back via `item.imdb_id`.
  const continueDisplay: CatalogItem[] = continueWatching.map((item) => ({
    imdb_id: item.key,
    media_type: item.media_type,
    name: item.name,
    year: item.year,
    poster_url: item.poster_url,
    backdrop_url: item.backdrop_url,
    description: null,
  }))

  const openItem = useCallback(
    (item: CatalogItem, from: View) => {
      setRestoreKey(cardKey(item))
      const continuing = continueWatching.find((entry) => entry.key === item.imdb_id)
      if (continuing) {
        playContinue(continuing)
        return
      }
      if (item.media_type === "series") {
        setDetailItem(item)
        setDetailBack(from)
        setView("detail")
      } else {
        playMovie(item)
      }
    },
    [continueWatching, playContinue, playMovie],
  )

  // Deep links (Smart Hub preview tiles) mount playback directly. A `tt…` id
  // resolves through the catalog pipeline; a numeric id opens a library item.
  useEffect(() => {
    return onDeepLink((streamId) => {
      if (streamId.startsWith("tt")) {
        void fetchCatalogDetail("movie", streamId)
          .then((meta) => {
            const item: CatalogItem = {
              imdb_id: streamId,
              media_type: "movie",
              name: meta.name,
              year: meta.year,
              poster_url: meta.poster_url,
              backdrop_url: meta.backdrop_url,
              description: meta.description,
            }
            launch(movieTarget(item), streamId, meta.name)
          })
          .catch(() => undefined)
        return
      }
      const id = Number(streamId)
      if (!Number.isFinite(id)) return
      void fetchMediaDetail(id)
        .then((detail) => setPlayable(playableFromDetail(detail)))
        .catch(() => undefined)
    })
  }, [launch])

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
          continueWatching={continueDisplay}
          simklWatchlist={simklWatchlist}
          hero={hero}
          loading={loading}
          loadError={loadError}
          restoreKey={restoreKey}
          onHeroChange={setHero}
          onSelect={(item) => openItem(item, "home")}
          onRetry={reload}
          onOpenSearch={() => setView("search")}
          onOpenLibrary={() => setView("library")}
          onOpenSimkl={() => setView("simkl")}
        />
      )}

      {view === "search" && (
        <SearchView onOpen={(item) => openItem(item, "search")} onBack={() => setView("home")} />
      )}

      {view === "library" && (
        <LibraryView onPlay={setPlayable} onBack={() => setView("home")} />
      )}

      {view === "simkl" && (
        <SimklView onBack={() => setView("home")} onChanged={refreshSimkl} />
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
