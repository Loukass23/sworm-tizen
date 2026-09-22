import { useEffect } from "react"
import { setFocus } from "@/lib/navigation"
import { Hero } from "./Hero"
import { Shelf } from "./Shelf"
import type { MediaSummary } from "@/lib/api"
import { formatDuration } from "@/lib/theme"

interface HomeViewProps {
  continueWatching: MediaSummary[]
  movies: MediaSummary[]
  series: MediaSummary[]
  hero: MediaSummary | null
  onHeroChange: (item: MediaSummary) => void
  onSelect: (item: MediaSummary) => void
}

export function HomeView({
  continueWatching,
  movies,
  series,
  hero,
  onHeroChange,
  onSelect,
}: HomeViewProps) {
  const firstId = continueWatching[0]?.id ?? movies[0]?.id ?? series[0]?.id

  useEffect(() => {
    if (firstId != null) {
      void setFocus(`card-${firstId}`)
    }
  }, [firstId])

  return (
    <div className="home">
      <Hero item={hero} />
      <div className="home__scroll">
        <Spotlight item={hero} />
        <div className="shelves">
          {continueWatching.length > 0 && (
            <Shelf title="Continue Watching" items={continueWatching} onFocusItem={onHeroChange} onSelect={onSelect} />
          )}
          {movies.length > 0 && (
            <Shelf title="Movies" items={movies} onFocusItem={onHeroChange} onSelect={onSelect} />
          )}
          {series.length > 0 && (
            <Shelf title="Series" items={series} onFocusItem={onHeroChange} onSelect={onSelect} />
          )}
        </div>
      </div>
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
