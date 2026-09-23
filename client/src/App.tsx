import { useCallback, useEffect, useState } from "react"
import { HomeView } from "@/components/HomeView"
import { PlayerScreen } from "@/components/player/PlayerScreen"
import { fetchLibrary, fetchMediaDetail, type MediaDetail, type MediaSummary } from "@/lib/api"
import { onDeepLink } from "@/services/tizenDeepLink"

interface Shelves {
  continueWatching: MediaSummary[]
  movies: MediaSummary[]
  series: MediaSummary[]
}

const EMPTY_SHELVES: Shelves = { continueWatching: [], movies: [], series: [] }

export default function App() {
  const [shelves, setShelves] = useState<Shelves>(EMPTY_SHELVES)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const [reloadToken, setReloadToken] = useState(0)
  const [hero, setHero] = useState<MediaSummary | null>(null)
  const [activeMedia, setActiveMedia] = useState<MediaDetail | null>(null)
  // Card that launched playback, so Home can restore focus on return.
  const [restoreId, setRestoreId] = useState<number | null>(null)

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      const [continueWatching, movies, series] = await Promise.allSettled([
        fetchLibrary({ progress: "resume", sort: "progress", per_page: 20 }),
        fetchLibrary({ kind: "movie", sort: "added_at", per_page: 20 }),
        fetchLibrary({ kind: "series", sort: "added_at", per_page: 20 }),
      ])
      if (cancelled) return

      const results = [continueWatching, movies, series]
      if (results.every((result) => result.status === "rejected")) {
        setLoadError(true)
      } else {
        setShelves({
          continueWatching: continueWatching.status === "fulfilled" ? continueWatching.value.items : [],
          movies: movies.status === "fulfilled" ? movies.value.items : [],
          series: series.status === "fulfilled" ? series.value.items : [],
        })
        setLoadError(false)
      }
      setLoading(false)
    })()
    return () => {
      cancelled = true
    }
  }, [reloadToken])

  const reloadLibrary = useCallback(() => {
    setLoading(true)
    setReloadToken((token) => token + 1)
  }, [])

  const loadDetail = useCallback(async (id: number) => {
    try {
      const detail = await fetchMediaDetail(id)
      setActiveMedia(detail)
    } catch (error) {
      console.error("failed to load media detail", error)
    }
  }, [])

  const openPlayer = useCallback(
    (item: MediaSummary) => {
      setRestoreId(item.id)
      void loadDetail(item.id)
    },
    [loadDetail],
  )

  const closePlayer = useCallback(() => setActiveMedia(null), [])

  // Deep links (Smart Hub preview tiles) mount the player directly.
  useEffect(() => {
    return onDeepLink((streamId) => {
      const id = Number(streamId)
      if (Number.isFinite(id)) void loadDetail(id)
    })
  }, [loadDetail])

  if (activeMedia) {
    // Keyed by media id so selecting a different title (including a Smart Hub
    // deep-link re-launch while the player is already mounted) fully remounts
    // the player: React state/refs are flushed and the native AVPlay surface is
    // torn down before the new source is opened.
    return <PlayerScreen key={activeMedia.id} media={activeMedia} onBack={closePlayer} />
  }

  return (
    <HomeView
      continueWatching={shelves.continueWatching}
      movies={shelves.movies}
      series={shelves.series}
      hero={hero}
      loading={loading}
      loadError={loadError}
      restoreId={restoreId}
      onHeroChange={setHero}
      onSelect={openPlayer}
      onRetry={reloadLibrary}
    />
  )
}
