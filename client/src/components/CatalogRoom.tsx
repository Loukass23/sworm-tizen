import { useEffect, useState } from "react"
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
  onRetry,
  onNavigate,
}: CatalogRoomProps) {
  const [showExit, setShowExit] = useState(false)

  const visibleShelves = shelves.filter((shelf) => shelf.items.length > 0)
  const isEmpty = visibleShelves.length === 0 && continueWatching.length === 0
  const firstKey = continueWatching[0]
    ? catalogFocusKey(continueWatching[0])
    : visibleShelves[0]?.items[0]
      ? catalogFocusKey(visibleShelves[0].items[0])
      : roomNavKey(room)
  const restoreExists =
    restoreKey != null &&
    (continueWatching.some((item) => catalogFocusKey(item) === restoreKey) ||
      visibleShelves.some((shelf) =>
        shelf.items.some((item) => catalogFocusKey(item) === restoreKey),
      ))
  const targetKey = restoreExists ? restoreKey : firstKey

  // Restore focus to the card that launched playback, else the first card.
  useEffect(() => {
    if (targetKey) void setFocus(targetKey)
  }, [targetKey])

  // Row 0 is the dock; then Continue Watching; then each rail.
  const rows = [
    ROOM_NAV_KEYS,
    ...(continueWatching.length > 0 ? [continueWatching.map(catalogFocusKey)] : []),
    ...visibleShelves.map((shelf) => shelf.items.map(catalogFocusKey)),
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

  // Back: close dialog → retry when offline → jump to the top of the room →
  // confirm exit on Home, or return Home from another room.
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
    const current = getCurrentFocusKey()
    if (current !== firstKey) {
      void setFocus(firstKey)
      return
    }
    if (room === "home") setShowExit(true)
    else onNavigate("home")
  })

  return (
    <div className="home">
      <Hero item={hero} />
      <div className="home__scroll">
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
                  initialFocusedKey={restoreKey}
                  onFocusItem={onHeroChange}
                  onSelect={onSelect}
                />
              )}
              {visibleShelves.map((shelf) => (
                <Shelf
                  key={shelf.key}
                  title={shelf.title}
                  items={shelf.items}
                  initialFocusedKey={restoreKey}
                  onFocusItem={onHeroChange}
                  onSelect={onSelect}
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
