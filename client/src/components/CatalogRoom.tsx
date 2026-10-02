import { useCallback, useEffect, useRef, useState } from "react"
import {
  getCurrentFocusKey,
  setFocus,
  useBackKey,
  useScopeLayout,
} from "@/lib/navigation"
import { Hero } from "./Hero"
import { Shelf } from "./Shelf"
import { SkeletonShelf } from "./SkeletonShelf"
import { OfflineState } from "./OfflineState"
import { ExitDialog } from "./ExitDialog"
import { MediaCardMenu, type CardMenuAction } from "./MediaCardMenu"
import { RoomNav } from "./shell/RoomNav"
import { catalogFocusKey } from "@/lib/keys"
import { ROOM_NAV_KEYS, roomNavKey, type RoomId } from "@/lib/rooms"
import type { CatalogItem } from "@/lib/api"

/** One named row of cards within a room. */
export interface RoomShelf {
  key: string
  title: string
  items: CatalogItem[]
}

interface CatalogRoomProps {
  room: RoomId
  /** Heading shown above the rails for non-Home rooms (Home uses the hero). */
  heading: string
  shelves: RoomShelf[]
  continueWatching: CatalogItem[]
  hero: CatalogItem | null
  loading: boolean
  loadError: boolean
  restoreKey: string | null
  onHeroChange: (item: CatalogItem) => void
  onSelect: (item: CatalogItem) => void
  /** Builds the long-press action menu for a card; omit to disable long-press. */
  cardActions?: (item: CatalogItem) => CardMenuAction[]
  onRetry: () => void
  onNavigate: (room: RoomId) => void
}

/**
 * A Harbor-style browse room: cinematic hero backdrop, the shared top dock, and
 * one or more transform-panned rails. Home, Movies and Shows are all this
 * component with different shelf sets, so the focus contract (a pure index
 * grid whose row 0 is the dock) is defined in exactly one place.
 */
export function CatalogRoom({
  room,
  heading,
  shelves,
  continueWatching,
  hero,
  loading,
  loadError,
  restoreKey,
  onHeroChange,
  onSelect,
  cardActions,
  onRetry,
  onNavigate,
}: CatalogRoomProps) {
  const [showExit, setShowExit] = useState(false)

  // Long-press action menu state. The originating focus key is remembered so
  // closing the menu returns focus to the card that opened it.
  const [menuItem, setMenuItem] = useState<CatalogItem | null>(null)
  const menuFocusRef = useRef<string | null>(null)

  const openMenu = useCallback((item: CatalogItem, focusKey: string) => {
    menuFocusRef.current = focusKey
    setMenuItem(item)
  }, [])

  const closeMenu = useCallback(() => {
    const key = menuFocusRef.current
    setMenuItem(null)
    if (key) void setFocus(key)
  }, [])

  const visibleShelves = shelves.filter((shelf) => shelf.items.length > 0)
  const isEmpty = visibleShelves.length === 0 && continueWatching.length === 0
  const firstKey = continueWatching[0]
    ? catalogFocusKey(continueWatching[0])
    : visibleShelves[0]?.items[0]
      ? catalogFocusKey(visibleShelves[0].items[0], visibleShelves[0].key)
      : roomNavKey(room)

  // App stores the restore key as the bare `card-<id>`; translate it to the
  // row-scoped key of the actual card so a title that lives in several rails
  // restores to a real, unique node.
  const restoreScoped = (() => {
    if (!restoreKey?.startsWith("card-")) return null
    if (restoreKey.startsWith("card-cw:")) {
      return continueWatching.some((item) => `card-${item.imdb_id}` === restoreKey)
        ? restoreKey
        : null
    }
    const imdb = restoreKey.slice("card-".length)
    for (const shelf of visibleShelves) {
      const match = shelf.items.find((item) => item.imdb_id === imdb)
      if (match) return catalogFocusKey(match, shelf.key)
    }
    return null
  })()
  const targetKey = restoreScoped ?? firstKey

  // Restore focus to the card that launched playback, else the first card.
  useEffect(() => {
    if (targetKey) void setFocus(targetKey)
  }, [targetKey])

  // Row 0 is the dock; then Continue Watching; then each rail. Each rail scopes
  // its focus keys by `shelf.key` so a duplicate title across rows stays unique.
  const rows = [
    ROOM_NAV_KEYS,
    ...(continueWatching.length > 0
      ? [continueWatching.map((item) => catalogFocusKey(item))]
      : []),
    ...visibleShelves.map((shelf) =>
      shelf.items.map((item) => catalogFocusKey(item, shelf.key)),
    ),
  ]
  useScopeLayout("root", !loadError ? { mode: "grid", rows } : { mode: "auto" })

  const focusFirst = () => {
    void setFocus(firstKey)
  }

  const cancelExit = () => {
    setShowExit(false)
    focusFirst()
  }

  const confirmExit = () => {
    const app = window.tizen?.application?.getCurrentApplication?.()
    if (app?.exit) {
      try {
        app.exit()
        return
      } catch {
        // Fall through to closing the dialog on non-Tizen hosts.
      }
    }
    setShowExit(false)
  }

  // Back: close dialog → retry when offline → return to this room's dock chip
  // (the menu for the tab you opened) → confirm exit on Home, or return Home.
  useBackKey(() => {
    if (showExit) {
      setShowExit(false)
      focusFirst()
      return
    }
    if (loadError) {
      onRetry()
      return
    }
    const navKey = roomNavKey(room)
    if (getCurrentFocusKey() !== navKey) {
      void setFocus(navKey)
      return
    }
    if (room === "home") setShowExit(true)
    else onNavigate("home")
  })

  return (
    <div className="home">
      <Hero item={hero} />
      <div className="home__scroll" data-room-scroll>
        <RoomNav active={room} onNavigate={onNavigate} />
        {room === "home" ? (
          <Spotlight item={hero} />
        ) : (
          <header className="room__header">
            <h1 className="room__title">{heading}</h1>
            <p className="room__subtitle">
              {visibleShelves.length} rows ·{" "}
              {visibleShelves.reduce((count, shelf) => count + shelf.items.length, 0)} titles
            </p>
          </header>
        )}
        <div className="shelves">
          {loadError ? (
            <OfflineState onRetry={onRetry} />
          ) : loading && isEmpty ? (
            <>
              <SkeletonShelf title="Continue Watching" />
              <SkeletonShelf title={heading} />
              <SkeletonShelf title="Featured" />
            </>
          ) : (
            <>
              {continueWatching.length > 0 && (
                <Shelf
                  title="Continue Watching"
                  items={continueWatching}
                  variant="wide"
                  initialFocusedKey={restoreScoped}
                  onFocusItem={onHeroChange}
                  onSelect={onSelect}
                  onLongPress={
                    cardActions
                      ? (item) => openMenu(item, catalogFocusKey(item))
                      : undefined
                  }
                />
              )}
              {visibleShelves.map((shelf) => (
                <Shelf
                  key={shelf.key}
                  title={shelf.title}
                  items={shelf.items}
                  rowId={shelf.key}
                  initialFocusedKey={restoreScoped}
                  onFocusItem={onHeroChange}
                  onSelect={onSelect}
                  onLongPress={
                    cardActions
                      ? (item) => openMenu(item, catalogFocusKey(item, shelf.key))
                      : undefined
                  }
                />
              ))}
              {isEmpty && (
                <div className="empty-state">
                  <p className="empty-state__title">Nothing to show yet</p>
                  <p className="empty-state__message">
                    Your addons returned no catalog rows. Check your connection, then retry.
                  </p>
                </div>
              )}
            </>
          )}
        </div>
      </div>
      {showExit && <ExitDialog onCancel={cancelExit} onConfirm={confirmExit} />}
      {menuItem && cardActions && (
        <MediaCardMenu
          title={menuItem.name}
          subtitle={menuItem.media_type === "series" ? "Series" : "Movie"}
          posterUrl={menuItem.poster_url}
          actions={cardActions(menuItem)}
          onClose={closeMenu}
        />
      )}
    </div>
  )
}

function Spotlight({ item }: { item: CatalogItem | null }) {
  return (
    <div className="spotlight">
      {item ? (
        <div key={item.imdb_id} className="spotlight__meta">
          <h1 className="spotlight__title">{item.name}</h1>
          <div className="spotlight__badges">
            {item.rating != null && (
              <span className="badge badge--rating">★ {item.rating.toFixed(1)}</span>
            )}
            {item.year != null && <span className="badge">{item.year}</span>}
            <span className="badge">{item.media_type === "series" ? "Series" : "Movie"}</span>
            {item.genres?.slice(0, 3).map((genre) => (
              <span key={genre} className="badge badge--genre">
                {genre}
              </span>
            ))}
          </div>
          {item.description && <p className="spotlight__subtitle">{item.description}</p>}
        </div>
      ) : (
        <div className="spotlight__meta">
          <h1 className="spotlight__title">SwormHarbor</h1>
          <p className="spotlight__subtitle">direct play · tizen 9.0</p>
        </div>
      )}
    </div>
  )
}
