import { useCallback, useEffect, useState } from "react"
import { getCurrentFocusKey, setFocus, updateAllLayouts, useBackKey } from "@/lib/navigation"
import { Hero } from "./Hero"
import { Shelf } from "./Shelf"
import { SkeletonShelf } from "./SkeletonShelf"
import { OfflineState } from "./OfflineState"
import { ExitDialog } from "./ExitDialog"
import type { MediaSummary } from "@/lib/api"
import { formatDuration } from "@/lib/theme"

interface HomeViewProps {
  continueWatching: MediaSummary[]
  movies: MediaSummary[]
  series: MediaSummary[]
  hero: MediaSummary | null
  loading: boolean
  loadError: boolean
  restoreId: number | null
  onHeroChange: (item: MediaSummary) => void
  onSelect: (item: MediaSummary) => void
  onRetry: () => void
}

export function HomeView({
  continueWatching,
  movies,
  series,
  hero,
  loading,
  loadError,
  restoreId,
  onHeroChange,
  onSelect,
  onRetry,
}: HomeViewProps) {
  const [showExit, setShowExit] = useState(false)

  const isEmpty = continueWatching.length === 0 && movies.length === 0 && series.length === 0
  const firstId = continueWatching[0]?.id ?? movies[0]?.id ?? series[0]?.id
  const restoreExists =
    restoreId != null &&
    (continueWatching.some((item) => item.id === restoreId) ||
      movies.some((item) => item.id === restoreId) ||
      series.some((item) => item.id === restoreId))
  const targetId = restoreExists ? restoreId : firstId

  // Restore focus to the card that launched playback, else the first card.
  useEffect(() => {
    if (targetId != null) void setFocus(`card-${targetId}`)
  }, [targetId])

  // Re-measure the spatial grid whenever a shelf hydrates. The "Continue
  // Watching" row can mount after the static rows, and the navigation engine
  // caches each focusable's coordinates — without this refresh, a later-mounted
  // top row is invisible to vertical D-pad traversal (UP clamps on the row below).
  useEffect(() => {
    if (loading) return
    void updateAllLayouts()
  }, [loading, continueWatching, movies, series])

  const focusFirst = useCallback(() => {
    if (firstId != null) void setFocus(`card-${firstId}`)
  }, [firstId])

  const cancelExit = useCallback(() => {
    setShowExit(false)
    focusFirst()
  }, [focusFirst])

  const confirmExit = useCallback(() => {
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
  }, [])

  // Back key: close dialog → retry when offline → jump to top shelf → confirm exit.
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
    if (firstId != null && current !== `card-${firstId}`) {
      void setFocus(`card-${firstId}`)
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
              <SkeletonShelf title="Continue Watching" />
              <SkeletonShelf title="Movies" />
              <SkeletonShelf title="Series" />
            </>
          ) : (
            <>
              {continueWatching.length > 0 && (
                <Shelf
                  title="Continue Watching"
                  items={continueWatching}
                  initialFocusedId={restoreId}
                  onFocusItem={onHeroChange}
                  onSelect={onSelect}
                />
              )}
              {movies.length > 0 && (
                <Shelf
                  title="Movies"
                  items={movies}
                  initialFocusedId={restoreId}
                  onFocusItem={onHeroChange}
                  onSelect={onSelect}
                />
              )}
              {series.length > 0 && (
                <Shelf
                  title="Series"
                  items={series}
                  initialFocusedId={restoreId}
                  onFocusItem={onHeroChange}
                  onSelect={onSelect}
                />
              )}
            </>
          )}
        </div>
      </div>
      {showExit && <ExitDialog onCancel={cancelExit} onConfirm={confirmExit} />}
    </div>
  )
}

function Spotlight({ item }: { item: MediaSummary | null }) {
  return (
    <div className="spotlight">
      {item ? (
        <div key={item.id} className="spotlight__meta">
          <h1 className="spotlight__title">{item.title}</h1>
          <div className="spotlight__badges">
            {item.kind === "episode" && item.series_title && (
              <span className="badge">{item.series_title}</span>
            )}
            {item.year != null && <span className="badge">{item.year}</span>}
            {item.resolution && <span className="badge">{item.resolution}</span>}
            {item.duration_ms != null && <span className="badge">{formatDuration(item.duration_ms)}</span>}
          </div>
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
