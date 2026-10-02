import { useCallback, useEffect, useRef, useState } from "react"
import { getCurrentFocusKey, setFocus, useBackKey, useScopeLayout } from "@/lib/navigation"
import { Hero } from "./Hero"
import { Shelf } from "./Shelf"
import { SkeletonShelf } from "./SkeletonShelf"
import { OfflineState } from "./OfflineState"
import { MediaCardMenu, type CardMenuAction } from "./MediaCardMenu"
import { RoomNav } from "./shell/RoomNav"
import { catalogFocusKey } from "@/lib/keys"
import { ROOM_NAV_KEYS, roomNavKey, type RoomId } from "@/lib/rooms"
import {
  animeToCatalogItem,
  fetchAnimeBrowse,
  fetchLibrary,
  fetchMediaDetail,
  playableFromDetail,
  saveCatalogFavorite,
  saveMediaFavorite,
  saveMediaWatched,
  type AnimeItem,
  type CatalogItem,
  type MediaSummary,
  type Playable,
} from "@/lib/api"

interface AnimeViewProps {
  onPlay: (playable: Playable) => void
  onOpenAnime: (item: AnimeItem) => void
  onNavigate: (room: RoomId) => void
}

interface AnimeShelf {
  id: string
  title: string
  items: CatalogItem[]
}

/**
 * Anime room: Jikan-backed browse rails (top airing / popular / favourited /
 * movies) plus the local anime library. Jikan items open the anime detail (MAL
 * id); local items play straight through the library pipeline.
 */
export function AnimeView({ onPlay, onOpenAnime, onNavigate }: AnimeViewProps) {
  const [jikanShelves, setJikanShelves] = useState<AnimeShelf[]>([])
  const [localItems, setLocalItems] = useState<CatalogItem[]>([])
  const [hero, setHero] = useState<CatalogItem | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const [reloadToken, setReloadToken] = useState(0)
  const [resolving, setResolving] = useState(false)
  const [resolveError, setResolveError] = useState<string | null>(null)

  const animeByKey = useRef<Map<string, AnimeItem>>(new Map())
  const localById = useRef<Map<string, MediaSummary>>(new Map())

  useEffect(() => {
    let cancelled = false
    void (async () => {
      setLoading(true)
      setLoadError(false)
      const [browse, library] = await Promise.allSettled([
        fetchAnimeBrowse(),
        fetchLibrary({ kind: "anime", sort: "added_at", per_page: 30 }),
      ])
      if (cancelled) return

      const rails = browse.status === "fulfilled" ? browse.value : []
      const animeMap = new Map<string, AnimeItem>()
      const shelves: AnimeShelf[] = rails
        .filter((rail) => rail.items.length > 0)
        .map((rail) => ({
          id: rail.id,
          title: rail.title,
          items: rail.items.map((item) => {
            animeMap.set(`mal-${item.external_id}`, item)
            return animeToCatalogItem(item)
          }),
        }))
      animeByKey.current = animeMap

      const summaries = library.status === "fulfilled" ? library.value.items : []
      const byId = new Map<string, MediaSummary>()
      const local: CatalogItem[] = summaries.map((item) => {
        byId.set(`lib-${item.id}`, item)
        return {
          imdb_id: `lib-${item.id}`,
          media_type: item.kind === "episode" ? "series" : "movie",
          name: item.series_title ?? item.title,
          year: item.year,
          poster_url: item.poster_url,
          backdrop_url: item.backdrop_url,
          description: null,
          watched: item.watched,
          favorite: item.favorite,
        }
      })
      localById.current = byId

      setJikanShelves(shelves)
      setLocalItems(local)
      // Only treat it as "offline" when both the catalog and the library were
      // unreachable; a Jikan-only failure still leaves the library browsable.
      setLoadError(browse.status !== "fulfilled" && library.status !== "fulfilled")
      setLoading(false)
    })()
    return () => {
      cancelled = true
    }
  }, [reloadToken])

  const rows = [
    ROOM_NAV_KEYS,
    ...jikanShelves.map((shelf) =>
      shelf.items.map((item) => catalogFocusKey(item, shelf.id)),
    ),
    ...(localItems.length > 0
      ? [localItems.map((item) => catalogFocusKey(item, "local"))]
      : []),
  ]
  useScopeLayout("root", !loadError ? { mode: "grid", rows } : { mode: "auto" })

  const firstKey = jikanShelves[0]?.items[0]
    ? catalogFocusKey(jikanShelves[0].items[0], jikanShelves[0].id)
    : localItems[0]
      ? catalogFocusKey(localItems[0], "local")
      : roomNavKey("anime")
  useEffect(() => {
    void setFocus(firstKey)
  }, [firstKey])

  useBackKey(() => {
    const navKey = roomNavKey("anime")
    if (getCurrentFocusKey() !== navKey) {
      void setFocus(navKey)
      return
    }
    onNavigate("home")
  })

  const reload = useCallback(() => setReloadToken((token) => token + 1), [])

  const openAnime = useCallback(
    (item: CatalogItem) => {
      const anime = animeByKey.current.get(item.imdb_id)
      if (anime) onOpenAnime(anime)
    },
    [onOpenAnime],
  )

  const playLocal = useCallback(
    async (item: CatalogItem) => {
      const summary = localById.current.get(item.imdb_id)
      if (!summary) return
      setResolving(true)
      setResolveError(null)
      try {
        onPlay(playableFromDetail(await fetchMediaDetail(summary.id)))
      } catch {
        setResolveError("Could not load this title.")
      } finally {
        setResolving(false)
      }
    },
    [onPlay],
  )

  const [menu, setMenu] = useState<{ item: CatalogItem; actions: CardMenuAction[] } | null>(null)
  const menuFocusRef = useRef<string | null>(null)
  const closeMenu = useCallback(() => {
    const key = menuFocusRef.current
    setMenu(null)
    if (key) void setFocus(key)
  }, [])

  const buildActions = useCallback(
    (item: CatalogItem): CardMenuAction[] => {
      // Local library anime: play + watched/favorite via the media endpoints.
      if (item.imdb_id.startsWith("lib-")) {
        const summary = localById.current.get(item.imdb_id)
        if (!summary) return []
        const watched = item.watched ?? summary.watched ?? false
        const favorite = item.favorite ?? summary.favorite ?? false
        const patch = (change: Partial<CatalogItem>) => {
          setLocalItems((current) =>
            current.map((entry) =>
              entry.imdb_id === item.imdb_id ? { ...entry, ...change } : entry,
            ),
          )
          localById.current.set(item.imdb_id, {
            ...summary,
            ...(change.watched != null ? { watched: change.watched } : {}),
            ...(change.favorite != null ? { favorite: change.favorite } : {}),
          })
        }
        return [
          { id: "play", label: "Play", onSelect: () => void playLocal(item) },
          {
            id: "watched",
            label: watched ? "Mark as unwatched" : "Mark as watched",
            onSelect: () => {
              const next = !watched
              patch({ watched: next })
              void saveMediaWatched(summary.id, next)
            },
          },
          {
            id: "favorite",
            label: favorite ? "Unfavorite" : "Favorite",
            onSelect: () => {
              const next = !favorite
              patch({ favorite: next })
              void saveMediaFavorite(summary.id, next)
            },
          },
        ]
      }

      // Jikan anime (`mal-<id>`): open the detail and toggle a local favorite.
      const anime = animeByKey.current.get(item.imdb_id)
      const favorite = item.favorite ?? false
      return [
        {
          id: "details",
          label: "Details",
          onSelect: () => {
            if (anime) onOpenAnime(anime)
          },
        },
        {
          id: "favorite",
          label: favorite ? "Unfavorite" : "Favorite",
          onSelect: () => {
            const next = !favorite
            setJikanShelves((current) =>
              current.map((shelf) => ({
                ...shelf,
                items: shelf.items.map((entry) =>
                  entry.imdb_id === item.imdb_id ? { ...entry, favorite: next } : entry,
                ),
              })),
            )
            void saveCatalogFavorite(
              {
                imdb_id: item.imdb_id,
                media_type: "series",
                title: item.name,
                poster_url: item.poster_url,
                backdrop_url: item.backdrop_url,
                year: item.year,
              },
              next,
            )
          },
        },
      ]
    },
    [onOpenAnime, playLocal],
  )

  const openMenu = useCallback(
    (item: CatalogItem, focusKey: string) => {
      menuFocusRef.current = focusKey
      setMenu({ item, actions: buildActions(item) })
    },
    [buildActions],
  )

  const isEmpty = jikanShelves.length === 0 && localItems.length === 0

  return (
    <div className="home">
      <Hero item={hero} />
      <div className="home__scroll" data-room-scroll>
        <RoomNav active="anime" onNavigate={onNavigate} />
        <header className="room__header">
          <h1 className="room__title">Anime</h1>
          <p className="room__subtitle">Top airing, popular, and your local library.</p>
        </header>
        <div className="shelves">
          {loadError ? (
            <OfflineState onRetry={reload} />
          ) : loading && isEmpty ? (
            <>
              <SkeletonShelf title="Top Airing" />
              <SkeletonShelf title="Most Popular" />
            </>
          ) : (
            <>
              {jikanShelves.map((shelf) => (
                <Shelf
                  key={shelf.id}
                  title={shelf.title}
                  items={shelf.items}
                  rowId={shelf.id}
                  onFocusItem={setHero}
                  onSelect={openAnime}
                  onLongPress={(item) => openMenu(item, catalogFocusKey(item, shelf.id))}
                />
              ))}
              {localItems.length > 0 && (
                <Shelf
                  title="In Your Library"
                  items={localItems}
                  rowId="local"
                  onFocusItem={setHero}
                  onSelect={(item) => void playLocal(item)}
                  onLongPress={(item) => openMenu(item, catalogFocusKey(item, "local"))}
                />
              )}
              {isEmpty && (
                <div className="empty-state">
                  <p className="empty-state__title">No anime found</p>
                  <p className="empty-state__message">
                    Couldn&rsquo;t reach the anime catalog. Check your connection, then retry.
                  </p>
                </div>
              )}
            </>
          )}
        </div>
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

      {menu && (
        <MediaCardMenu
          title={menu.item.name}
          subtitle={menu.item.media_type === "series" ? "Series" : "Movie"}
          posterUrl={menu.item.poster_url}
          actions={menu.actions}
          onClose={closeMenu}
        />
      )}
    </div>
  )
}
