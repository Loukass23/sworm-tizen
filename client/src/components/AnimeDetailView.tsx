import { useCallback, useEffect, useState } from "react"
import { setFocus, useBackKey, useFocusable, useScopeLayout } from "@/lib/navigation"
import { fetchStreamCandidates, type AnimeItem, type Playable, type StreamMeta } from "@/lib/api"
import { Artwork } from "./Artwork"

interface AnimeDetailViewProps {
  item: AnimeItem
  onPlay: (playable: Playable) => void
  onBack: () => void
}

const PLAY_KEY = "anime-play"

function candidateMeta(candidate: {
  quality: string | null
  via: string
  name: string | null
  description: string | null
}): StreamMeta {
  return {
    quality: candidate.quality,
    resolution: null,
    codec: null,
    size_bytes: null,
    via: candidate.via,
    name: candidate.name,
    description: candidate.description,
  }
}

/**
 * Anime detail (Jikan metadata) with a Play action. Jikan items carry a MAL id,
 * not an IMDb id, so playback resolves the top stream candidate by title through
 * the provider pipeline. The `target` handed to the player lets its in-player
 * stream picker switch sources too.
 */
export function AnimeDetailView({ item, onPlay, onBack }: AnimeDetailViewProps) {
  const [resolving, setResolving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useScopeLayout("root", { mode: "grid", rows: [[PLAY_KEY]] })

  useEffect(() => {
    void setFocus(PLAY_KEY)
  }, [])

  useBackKey(onBack)

  const play = useCallback(async () => {
    setResolving(true)
    setError(null)
    try {
      const candidates = await fetchStreamCandidates({
        title: item.title,
        year: item.year,
        media_type: "series",
        imdb_id: null,
      })
      const best = candidates.find((candidate) => candidate.url)
      if (!best) {
        setError("No playable stream found for this title.")
        return
      }
      onPlay({
        key: `mal-${item.external_id}`,
        title: item.title,
        stream_url: best.url,
        stream: candidateMeta(best),
        poster_url: item.poster_url,
        backdrop_url: item.poster_url,
        media_id: null,
        resume: null,
        catalog: null,
        target: {
          title: item.title,
          year: item.year,
          media_type: "series",
          season: null,
          episode: null,
          imdb_id: null,
        },
      })
    } catch {
      setError("No playable stream found for this title.")
    } finally {
      setResolving(false)
    }
  }, [item, onPlay])

  return (
    <div className="detail">
      <div
        className="detail__backdrop"
        style={item.poster_url ? { backgroundImage: `url("${item.poster_url}")` } : undefined}
      />
      <div className="detail__dim" />

      <div className="detail__content">
        <div className="detail__hero">
          <Artwork className="detail__poster" src={item.poster_url} title={item.title} />
          <div className="detail__hero-meta">
            <h1 className="detail__title">{item.title}</h1>
            <div className="detail__badges">
              {item.year != null && <span className="badge">{item.year}</span>}
              <span className="badge">Anime</span>
              {item.episodes != null && <span className="badge">{item.episodes} episodes</span>}
              {item.status && <span className="badge badge--genre">{item.status}</span>}
            </div>
            {item.synopsis && <p className="detail__overview">{item.synopsis}</p>}
            <div className="detail__actions">
              <PlayButton onSelect={play} />
            </div>
          </div>
        </div>
      </div>

      {resolving && (
        <div className="detail__resolving" role="alert">
          <div className="player__spinner" />
          <p>Finding a stream…</p>
        </div>
      )}
      {error && (
        <div className="detail__error" role="alert">
          <p>{error}</p>
        </div>
      )}
    </div>
  )
}

function PlayButton({ onSelect }: { onSelect: () => void }) {
  const { ref, focused } = useFocusable({
    focusKey: PLAY_KEY,
    onEnterPress: onSelect,
    accessibilityLabel: "Play",
  })
  return (
    <button
      ref={ref}
      type="button"
      data-focused={focused}
      className="detail__play tv-focusable"
      aria-label="Play"
      onClick={onSelect}
    >
      <svg viewBox="0 0 24 24" aria-hidden="true" className="detail__play-icon">
        <path d="M8 5v14l11-7z" fill="currentColor" />
      </svg>
      Play
    </button>
  )
}
