import { useEffect, useState } from "react"
import { getCurrentFocusKey, setFocus, useBackKey, useFocusable, useScopeLayout } from "@/lib/navigation"
import { Hero } from "./Hero"
import { Shelf } from "./Shelf"
import { catalogFocusKey } from "@/lib/keys"
import { SkeletonShelf } from "./SkeletonShelf"
import { OfflineState } from "./OfflineState"
import { ExitDialog } from "./ExitDialog"
import type { CatalogEntry, CatalogItem } from "@/lib/api"

interface HomeViewProps {
  catalogs: CatalogEntry[]
  /** Catalog items keyed by `${media_type}/${catalog_id}`. */
  shelves: Record<string, CatalogItem[]>
  hero: CatalogItem | null
  loading: boolean
  loadError: boolean
  restoreKey: string | null
  onHeroChange: (item: CatalogItem) => void
  onSelect: (item: CatalogItem) => void
  onRetry: () => void
  onOpenSearch: () => void
}

const SEARCH_KEY = "nav-search"

export function HomeView({
  catalogs,
  shelves,
  hero,
  loading,
  loadError,
  restoreKey,
  onHeroChange,
  onSelect,
  onRetry,
  onOpenSearch,
}: HomeViewProps) {
  const [showExit, setShowExit] = useState(false)

  const visibleShelves = catalogs
    .map((entry) => ({ entry, items: shelves[`${entry.media_type}/${entry.id}`] ?? [] }))
    .filter((shelf) => shelf.items.length > 0)

  const isEmpty = visibleShelves.length === 0
  const firstKey = visibleShelves[0]?.items[0]
    ? catalogFocusKey(visibleShelves[0].items[0])
    : SEARCH_KEY
  const restoreExists =
    restoreKey != null &&
    visibleShelves.some((shelf) => shelf.items.some((item) => catalogFocusKey(item) === restoreKey))
  const targetKey = restoreExists ? restoreKey : firstKey

  // Restore focus to the card that launched playback, else the first card.
  useEffect(() => {
    if (targetKey) void setFocus(targetKey)
  }, [targetKey])

  // The home shelves are a pure index grid: Up/Down switch rows, Left/Right
  // move within a row. The top row is the standalone Search button.
  const rows = [
    [SEARCH_KEY],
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

  // Back key: close dialog → retry when offline → jump to top row → confirm exit.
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
    } else {
      setShowExit(true)
    }
  })

  return (
    <div className="home">
      <Hero item={hero} />
      <div className="home__scroll">
        <Spotlight item={hero} />
        <div className="shelves">
          {loadError ? (
            <OfflineState onRetry={onRetry} />
          ) : loading && isEmpty ? (
            <>
              <SkeletonShelf title="Popular Movies" />
              <SkeletonShelf title="New Movies" />
              <SkeletonShelf title="Popular Series" />
            </>
          ) : (
            <>
              <nav className="home__nav" aria-label="Navigation">
                <SearchButton onSelect={onOpenSearch} />
              </nav>
              {visibleShelves.map((shelf) => (
                <Shelf
                  key={`${shelf.entry.media_type}/${shelf.entry.id}`}
                  title={shelf.entry.name}
                  items={shelf.items}
                  initialFocusedKey={restoreKey}
                  onFocusItem={onHeroChange}
                  onSelect={onSelect}
                />
              ))}
            </>
          )}
        </div>
      </div>
      {showExit && <ExitDialog onCancel={cancelExit} onConfirm={confirmExit} />}
    </div>
  )
}

function SearchButton({ onSelect }: { onSelect: () => void }) {
  const { ref, focused } = useFocusable({
    focusKey: SEARCH_KEY,
    onEnterPress: () => onSelect(),
    accessibilityLabel: "Search",
  })

  return (
    <button
      ref={ref}
      type="button"
      data-focused={focused}
      className="nav-chip tv-focusable"
      aria-label="Search"
      onClick={onSelect}
    >
      <svg viewBox="0 0 24 24" aria-hidden="true" className="nav-chip__icon">
        <path
          d="M10 2a8 8 0 105.29 14l5.35 5.35 1.41-1.41L16.7 14.6A8 8 0 0010 2zm0 2a6 6 0 110 12 6 6 0 010-12z"
          fill="currentColor"
        />
      </svg>
      Search
    </button>
  )
}

function Spotlight({ item }: { item: CatalogItem | null }) {
  return (
    <div className="spotlight">
      {item ? (
        <div key={item.imdb_id} className="spotlight__meta">
          <h1 className="spotlight__title">{item.name}</h1>
          <div className="spotlight__badges">
            {item.year != null && <span className="badge">{item.year}</span>}
            <span className="badge">{item.media_type === "series" ? "Series" : "Movie"}</span>
          </div>
          {item.description && <p className="spotlight__subtitle">{item.description}</p>}
        </div>
      ) : (
        <div className="spotlight__meta">
          <h1 className="spotlight__title">Sworm</h1>
          <p className="spotlight__subtitle">direct play · tizen 9.0</p>
        </div>
      )}
    </div>
  )
}
