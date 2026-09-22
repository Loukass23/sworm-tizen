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
  const [hero, setHero] = useState<MediaSummary | null>(null)
  const [activeMedia, setActiveMedia] = useState<MediaDetail | null>(null)

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const [continueWatching, movies, series] = await Promise.all([
          fetchLibrary({ progress: "resume", sort: "progress", per_page: 20 }),
          fetchLibrary({ kind: "movie", sort: "added_at", per_page: 20 }),
          fetchLibrary({ kind: "series", sort: "added_at", per_page: 20 }),
        ])
        if (!cancelled) {
          setShelves({
            continueWatching: continueWatching.items,
            movies: movies.items,
            series: series.items,
          })
        }
      } catch (error) {
        console.error("failed to load library", error)
      }
    })()
    return () => {
      cancelled = true
    }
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
    return <PlayerScreen media={activeMedia} onBack={closePlayer} />
  }

  return (
    <HomeView
      continueWatching={shelves.continueWatching}
      movies={shelves.movies}
      series={shelves.series}
      hero={hero}
      onHeroChange={setHero}
      onSelect={openPlayer}
    />
  )
}
