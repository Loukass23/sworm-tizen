import { useCallback, useEffect, useState } from "react"
import { setFocus, useBackKey, useFocusable, useScopeLayout } from "@/lib/navigation"
import {
  fetchCatalogDetail,
  resolveCatalogStream,
  type CatalogDetail,
  type CatalogItem,
  type Playable,
} from "@/lib/api"
import { Artwork } from "./Artwork"
import { RatingBadge } from "./RatingBadge"

interface MovieDetailViewProps {
  item: CatalogItem
  onPlay: (playable: Playable) => void
  onBack: () => void
}

const PLAY_KEY = "movie-play"

/**
 * Movie detail: full-bleed backdrop, a poster + metadata hero (rating, runtime,
 * genres, cast) and a single focusable Play action. Selecting Play resolves a
 * stream for the movie's IMDb id through the provider pipeline and hands it to
 * the player — movies previously launched straight from the grid.
 */
export function MovieDetailView({ item, onPlay, onBack }: MovieDetailViewProps) {
  const [detail, setDetail] = useState<CatalogDetail | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(false)
  const [resolving, setResolving] = useState(false)
  const [resolveError, setResolveError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    fetchCatalogDetail("movie", item.imdb_id)
      .then((result) => {
        if (!cancelled) setDetail(result)
      })
      .catch(() => {
        if (!cancelled) setError(true)
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [item.imdb_id])

  useScopeLayout("root", { mode: "grid", rows: [[PLAY_KEY]] })

  useEffect(() => {
    void setFocus(PLAY_KEY)
  }, [])

  useBackKey(onBack)

  const backdrop = detail?.backdrop_url ?? item.backdrop_url
  const poster = detail?.poster_url ?? item.poster_url
  const description = detail?.description ?? item.description
  const rating = detail?.rating ?? item.rating ?? null
  const genres = detail?.genres?.length ? detail.genres : (item.genres ?? [])

  const play = useCallback(async () => {
    setResolving(true)
    setResolveError(null)
    try {
      const resolved = await resolveCatalogStream({
        imdb_id: item.imdb_id,
        media_type: "movie",
        title: detail?.name ?? item.name,
        year: detail?.year ?? item.year,
      })
      onPlay({
        key: item.imdb_id,
        title: item.name,
        stream_url: resolved.stream_url,
        stream: resolved.stream,
        poster_url: poster ?? null,
        backdrop_url: backdrop ?? null,
        media_id: null,
        resume: resolved.resume,
        catalog: {
          imdb_id: item.imdb_id,
          media_type: "movie",
          title: item.name,
          poster_url: poster ?? null,
          backdrop_url: backdrop ?? null,
          year: detail?.year ?? item.year,
          season: null,
          episode: null,
        },
      })
    } catch {
      setResolveError("No playable stream found for this title. Try another one.")
    } finally {
      setResolving(false)
    }
  }, [detail, item, onPlay, poster, backdrop])

  return (
    <div className="detail">
      <div
        className="detail__backdrop"
        style={backdrop ? { backgroundImage: `url("${backdrop}")` } : undefined}
      />
      <div className="detail__dim" />

      <div className="detail__content">
        <div className="detail__hero">
          <Artwork className="detail__poster" src={poster} title={item.name} />
          <div className="detail__hero-meta">
            <h1 className="detail__title">{item.name}</h1>
            <div className="detail__badges">
              {rating != null && <RatingBadge source="imdb" value={rating} />}
              {detail?.tmdb_rating != null && (
                <RatingBadge source="tmdb" value={detail.tmdb_rating} />
              )}
              {item.year != null && <span className="badge">{item.year}</span>}
              <span className="badge">Movie</span>
              {detail?.runtime && <span className="badge">{detail.runtime}</span>}
              {genres.map((genre) => (
                <span key={genre} className="badge badge--genre">
                  {genre}
                </span>
              ))}
            </div>
            {description && <p className="detail__overview">{description}</p>}
            {detail?.rich_cast && detail.rich_cast.length > 0 ? (
              <div className="detail__cast-strip" aria-label="Cast">
                {detail.rich_cast.map((member) => (
                  <div key={member.id ?? member.name} className="detail__cast-card">
                    {member.profile_url ? (
                      <img
                        src={member.profile_url}
                        alt={member.name}
                        className="detail__cast-photo"
                      />
                    ) : (
                      <div className="detail__cast-photo" />
                    )}
                    <span className="detail__cast-name">{member.name}</span>
                    {member.character && (
                      <span className="detail__cast-role">{member.character}</span>
                    )}
                  </div>
                ))}
              </div>
            ) : detail?.cast && detail.cast.length > 0 ? (
              <p className="detail__cast">
                <span className="detail__cast-label">Cast</span>
                {detail.cast.slice(0, 8).join(", ")}
              </p>
            ) : null}
            <div className="detail__actions">
              <PlayButton onSelect={play} />
            </div>
          </div>
        </div>

        {loading && <p className="detail__status">Loading details…</p>}
        {error && <p className="detail__status">Could not load details for this title.</p>}
      </div>

      {resolving && (
        <div className="detail__resolving" role="alert">
          <div className="player__spinner" />
          <p>Finding a stream…</p>
        </div>
      )}
      {resolveError && (
        <div className="detail__error" role="alert">
          <p>{resolveError}</p>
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
