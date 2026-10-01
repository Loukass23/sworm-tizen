import { useCallback, useEffect, useState } from "react"
import { CatalogRoom, type RoomShelf } from "@/components/CatalogRoom"
import { SearchView } from "@/components/SearchView"
import { SeriesDetailView } from "@/components/SeriesDetailView"
import { MovieDetailView } from "@/components/MovieDetailView"
import { AnimeView } from "@/components/AnimeView"
import { AnimeDetailView } from "@/components/AnimeDetailView"
import { LibraryView } from "@/components/LibraryView"
import { SettingsView } from "@/components/SettingsView"
import { Splash } from "@/components/Splash"
import { PlayerScreen } from "@/components/player/PlayerScreen"
import type { RoomId } from "@/lib/rooms"
import {
  fetchCatalog,
  fetchCatalogContinue,
  fetchCatalogDetail,
  fetchCatalogs,
  fetchMediaDetail,
  fetchSimklWatchlist,
  playableFromDetail,
  resolveCatalogStream,
  type AnimeItem,
  type CatalogContinueItem,
  type CatalogEntry,
  type CatalogItem,
  type CatalogProgressTarget,
  type Playable,
} from "@/lib/api"
import { onDeepLink } from "@/services/tizenDeepLink"
import {
  dispatchNavKey,
  idleSnapshot,
  publishSnapshot,
  subscribeRemoteCommands,
} from "@/lib/remoteHost"

/** A room, plus the full-screen per-title detail flows layered over it. */
type View = RoomId | "detail" | "anime-detail"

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
  const [detailBack, setDetailBack] = useState<RoomId>("home")
  const [animeItem, setAnimeItem] = useState<AnimeItem | null>(null)
  const [playable, setPlayable] = useState<Playable | null>(null)
  const [restoreKey, setRestoreKey] = useState<string | null>(null)

  // Movie resolution runs behind a lightweight overlay.
  const [resolvingTitle, setResolvingTitle] = useState<string | null>(null)
  const [resolveError, setResolveError] = useState<string | null>(null)

  // Simkl watchlist (empty unless connected) + a refresh token for the connect flow.
  const [simklWatchlist, setSimklWatchlist] = useState<CatalogItem[]>([])
  const [simklToken, setSimklToken] = useState(0)

  // Boot splash: hold a branded overlay until the first catalog load settles
  // (with a short minimum so it never blinks), then fade it out. Only the very
  // first boot shows it — manual reloads fall back to the in-room skeletons.
  const [splash, setSplash] = useState<"shown" | "leaving" | "gone">("shown")
  const [splashMinElapsed, setSplashMinElapsed] = useState(false)
  const splashReady = splashMinElapsed && !loading

  useEffect(() => {
    const timer = window.setTimeout(() => setSplashMinElapsed(true), 900)
    return () => window.clearTimeout(timer)
  }, [])

  useEffect(() => {
    if (!splashReady) return
    const timer = window.setTimeout(() => setSplash("gone"), 420)
    return () => window.clearTimeout(timer)
  }, [splashReady])

  // Drop the pre-JS boot splash now that the React splash is painted.
  useEffect(() => {
    document.getElementById("boot-splash")?.remove()
  }, [])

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

  // Companion remote: publish an idle "now playing" snapshot at boot, and route
  // phone navigation through the same keyboard layer the TV remote uses.
  useEffect(() => {
    publishSnapshot(idleSnapshot())
    return subscribeRemoteCommands((command) => {
      if (command.action === "nav") {
        dispatchNavKey(command.key)
        return true
      }
      if (command.action === "openSearch") {
        setView("search")
        return true
      }
      return false
    })
  }, [])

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

  const navigate = useCallback((room: RoomId) => setView(room), [])

  const openAnime = useCallback((item: AnimeItem) => {
    setAnimeItem(item)
    setView("anime-detail")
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

  const playContinue = useCallback(
    (item: CatalogContinueItem) => launch(continueTarget(item), item.key, item.name),
    [launch],
  )

  // Continue-watching entries are keyed by their unique target id so two episodes
  // of the same series never collide as cards. The `cw:` namespace also keeps a
  // continue card's focus key distinct from the *same title's* catalog card, so
  // the D-pad never sees two nodes sharing one `card-<id>` key.
  const continueDisplay: CatalogItem[] = continueWatching.map((item) => ({
    imdb_id: `cw:${item.key}`,
    media_type: item.media_type,
    name: item.name,
    year: item.year,
    // Continue cards render 16:9 (Harbor's wide shape), so prefer the backdrop.
    poster_url: item.backdrop_url ?? item.poster_url,
    backdrop_url: item.backdrop_url,
    description: null,
  }))

  const openItem = useCallback(
    (item: CatalogItem, from: RoomId) => {
      setRestoreKey(cardKey(item))
      const continuing = continueWatching.find(
        (entry) => `cw:${entry.key}` === item.imdb_id || entry.key === item.imdb_id,
      )
      if (continuing) {
        playContinue(continuing)
        return
      }
      // Both movies and series open a detail screen; the detail's Play action
      // resolves the stream. Continue-watching entries above still resume
      // straight into the player.
      setDetailItem(item)
      setDetailBack(from)
      setView("detail")
    },
    [continueWatching, playContinue],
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

  // Catalog rows split by media type so Movies / Shows are the same rail
  // component with a filtered shelf set.
  const catalogShelves = catalogs
    .map((entry) => ({
      key: `${entry.media_type}/${entry.id}`,
      title: entry.name,
      mediaType: entry.media_type,
      items: shelves[`${entry.media_type}/${entry.id}`] ?? [],
    }))
    .filter((shelf) => shelf.items.length > 0)

  const roomShelf = (shelf: (typeof catalogShelves)[number]): RoomShelf => ({
    key: shelf.key,
    title: shelf.title,
    items: shelf.items,
  })

  const homeShelves: RoomShelf[] = [
    ...catalogShelves.map(roomShelf),
    ...(simklWatchlist.length > 0
      ? [{ key: "simkl", title: "Simkl Watchlist", items: simklWatchlist }]
      : []),
  ]
  const movieShelves = catalogShelves.filter((s) => s.mediaType === "movie").map(roomShelf)
  const seriesShelves = catalogShelves.filter((s) => s.mediaType === "series").map(roomShelf)

  const continueMovies = continueDisplay.filter((item) => item.media_type === "movie")
  const continueSeries = continueDisplay.filter((item) => item.media_type === "series")

  return (
    <>
      {view === "home" && (
        <CatalogRoom
          room="home"
          heading="Home"
          shelves={homeShelves}
          continueWatching={continueDisplay}
          hero={hero}
          loading={loading}
          loadError={loadError}
          restoreKey={restoreKey}
          onHeroChange={setHero}
          onSelect={(item) => openItem(item, "home")}
          onRetry={reload}
          onNavigate={navigate}
        />
      )}

      {view === "movies" && (
        <CatalogRoom
          room="movies"
          heading="Movies"
          shelves={movieShelves}
          continueWatching={continueMovies}
          hero={hero}
          loading={loading}
          loadError={loadError}
          restoreKey={restoreKey}
          onHeroChange={setHero}
          onSelect={(item) => openItem(item, "movies")}
          onRetry={reload}
          onNavigate={navigate}
        />
      )}

      {view === "shows" && (
        <CatalogRoom
          room="shows"
          heading="Shows"
          shelves={seriesShelves}
          continueWatching={continueSeries}
          hero={hero}
          loading={loading}
          loadError={loadError}
          restoreKey={restoreKey}
          onHeroChange={setHero}
          onSelect={(item) => openItem(item, "shows")}
          onRetry={reload}
          onNavigate={navigate}
        />
      )}

      {view === "anime" && (
        <AnimeView onPlay={setPlayable} onOpenAnime={openAnime} onNavigate={navigate} />
      )}

      {view === "library" && (
        <LibraryView room="library" onPlay={setPlayable} onNavigate={navigate} />
      )}

      {view === "search" && (
        <SearchView onOpen={(item) => openItem(item, "search")} onNavigate={navigate} />
      )}

      {view === "settings" && (
        <SettingsView onNavigate={navigate} onSimklChanged={refreshSimkl} />
      )}

      {view === "detail" &&
        detailItem &&
        (detailItem.media_type === "movie" ? (
          <MovieDetailView
            item={detailItem}
            onPlay={setPlayable}
            onBack={() => setView(detailBack)}
          />
        ) : (
          <SeriesDetailView
            item={detailItem}
            onPlay={setPlayable}
            onBack={() => setView(detailBack)}
          />
        ))}

      {view === "anime-detail" && animeItem && (
        <AnimeDetailView
          item={animeItem}
          onPlay={setPlayable}
          onBack={() => setView("anime")}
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

      {splash !== "gone" && <Splash leaving={splashReady} />}
    </>
  )
}
