import { useCallback, useEffect, useRef, useState } from "react"
import { getCurrentFocusKey, setFocus, useBackKey, useScopeLayout } from "@/lib/navigation"
import { catalogFocusKey } from "@/lib/keys"
import { Shelf } from "./Shelf"
import { OfflineState } from "./OfflineState"
import { MediaCardMenu, type CardMenuAction } from "./MediaCardMenu"
import { RoomNav } from "./shell/RoomNav"
import { ROOM_NAV_KEYS, roomNavKey, type RoomId } from "@/lib/rooms"
import {
  fetchLibrary,
  fetchMediaDetail,
  playableFromDetail,
  saveMediaFavorite,
  saveMediaWatched,
  type CatalogItem,
  type MediaSummary,
  type Playable,
} from "@/lib/api"

interface LibraryViewProps {
  room: RoomId
  onPlay: (playable: Playable) => void
  onNavigate: (room: RoomId) => void
}

function toDisplay(item: MediaSummary): CatalogItem {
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
}

/**
 * Local (scanner-backed) library room. Reuses the shared `Shelf`/`CatalogItem`
 * cards as the catalog rooms; selection resolves the numeric `media_items` row
 * and hands a `Playable` back up.
 */
export function LibraryView({ room, onPlay, onNavigate }: LibraryViewProps) {
  const [shelves, setShelves] = useState<Array<{ title: string; items: CatalogItem[] }>>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const [resolving, setResolving] = useState(false)
  const [resolveError, setResolveError] = useState<string | null>(null)
  const [reloadToken, setReloadToken] = useState(0)
  const byId = useRef<Map<string, MediaSummary>>(new Map())

  useEffect(() => {
    let cancelled = false
    void (async () => {
      setLoading(true)
      const results = await Promise.allSettled([
        fetchLibrary({ progress: "resume", sort: "progress", per_page: 20 }),
        fetchLibrary({ kind: "movie", sort: "added_at", per_page: 30 }),
        fetchLibrary({ kind: "series", sort: "added_at", per_page: 30 }),
        fetchLibrary({ kind: "anime", sort: "added_at", per_page: 30 }),
      ])
      if (cancelled) return

      const lists = results.map((r) => (r.status === "fulfilled" ? r.value.items : []))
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
      push("Continue Watching", lists[0] ?? [])
      push("Movies", lists[1] ?? [])
      push("Series", lists[2] ?? [])
      push("Anime", lists[3] ?? [])

      setShelves(next)
      setLoadError(next.length === 0)
      setLoading(false)
    })()
    return () => {
      cancelled = true
    }
  }, [reloadToken])

  const rows = [
    ROOM_NAV_KEYS,
    ...shelves.map((shelf) =>
      shelf.items.map((item) => catalogFocusKey(item, shelf.title)),
    ),
  ]
  useScopeLayout("root", !loadError ? { mode: "grid", rows } : { mode: "auto" })

  const firstKey = shelves[0]?.items[0]
    ? catalogFocusKey(shelves[0].items[0], shelves[0].title)
    : roomNavKey(room)
  useEffect(() => {
    void setFocus(firstKey)
  }, [firstKey])

  useBackKey(() => {
    const navKey = roomNavKey(room)
    if (getCurrentFocusKey() !== navKey) {
      void setFocus(navKey)
      return
    }
    onNavigate("home")
  })

  const reload = useCallback(() => setReloadToken((token) => token + 1), [])

  const [menu, setMenu] = useState<{ item: CatalogItem; actions: CardMenuAction[] } | null>(null)
  const menuFocusRef = useRef<string | null>(null)
  const closeMenu = useCallback(() => {
    const key = menuFocusRef.current
    setMenu(null)
    if (key) void setFocus(key)
  }, [])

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

  const buildActions = useCallback(
    (item: CatalogItem): CardMenuAction[] => {
      const summary = byId.current.get(item.imdb_id)
      if (!summary) return []
      const watched = item.watched ?? summary.watched ?? false
      const favorite = item.favorite ?? summary.favorite ?? false

      const patch = (change: Partial<CatalogItem>) => {
        setShelves((current) =>
          current.map((shelf) => ({
            ...shelf,
            items: shelf.items.map((entry) =>
              entry.imdb_id === item.imdb_id ? { ...entry, ...change } : entry,
            ),
          })),
        )
        byId.current.set(item.imdb_id, {
          ...summary,
          ...(change.watched != null ? { watched: change.watched } : {}),
          ...(change.favorite != null ? { favorite: change.favorite } : {}),
        })
      }

      return [
        { id: "play", label: "Play", onSelect: () => void openItem(item) },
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
    },
    [openItem],
  )

  const openMenu = useCallback(
    (item: CatalogItem, focusKey: string) => {
      menuFocusRef.current = focusKey
      setMenu({ item, actions: buildActions(item) })
    },
    [buildActions],
  )

  return (
    <div className="library">
      <RoomNav active={room} onNavigate={onNavigate} />
      <div className="library__head">
        <h1 className="library__title">Library</h1>
      </div>
      <div className="library__body" data-room-scroll>
        {loadError && !loading ? (
          <OfflineState onRetry={reload} />
        ) : loading && shelves.length === 0 ? (
          <p className="library__status">Loading library…</p>
        ) : (
          <>
            {shelves.map((shelf) => (
              <Shelf
                key={shelf.title}
                title={shelf.title}
                items={shelf.items}
                rowId={shelf.title}
                onFocusItem={() => undefined}
                onSelect={(item) => void openItem(item)}
                onLongPress={(item) => openMenu(item, catalogFocusKey(item, shelf.title))}
              />
            ))}
            {shelves.length === 0 && (
              <p className="library__status">
                No media found. Add files to the media root and rescan.
              </p>
            )}
          </>
        )}
      </div>

      {menu && (
        <MediaCardMenu
          title={menu.item.name}
          subtitle={menu.item.media_type === "series" ? "Series" : "Movie"}
          posterUrl={menu.item.poster_url}
          actions={menu.actions}
          onClose={closeMenu}
        />
      )}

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
