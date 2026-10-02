import { useCallback, useEffect, useMemo, useState } from "react"
import { setFocus, useBackKey, useFocusable, useScopeLayout } from "@/lib/navigation"
import {
  fetchCatalogDetail,
  resolveCatalogStream,
  type CatalogDetail,
  type CatalogEpisode,
  type CatalogItem,
  type Playable,
} from "@/lib/api"
import { Artwork } from "./Artwork"
import { RatingBadge } from "./RatingBadge"

interface SeriesDetailViewProps {
  item: CatalogItem
  onPlay: (playable: Playable) => void
  onBack: () => void
}

const EPISODE_COLS = 6

/**
 * Minimal series detail: season selector + episode grid sourced from Cinemeta's
 * `meta.videos`. Selecting an episode resolves a stream for `tt…:S:E` through
 * the provider pipeline and hands it to the player.
 */
export function SeriesDetailView({ item, onPlay, onBack }: SeriesDetailViewProps) {
  const [detail, setDetail] = useState<CatalogDetail | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(false)
  const [season, setSeason] = useState<number | null>(null)
  const [resolving, setResolving] = useState(false)
  const [resolveError, setResolveError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    fetchCatalogDetail(item.media_type, item.imdb_id)
      .then((result) => {
        if (cancelled) return
        setDetail(result)
        const firstSeason = result.episodes.find((e) => e.season != null)?.season ?? null
        setSeason(firstSeason)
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
  }, [item.media_type, item.imdb_id])

  const seasons = useMemo(() => {
    if (!detail) return []
    const set = new Set<number>()
    for (const episode of detail.episodes) set.add(episode.season ?? 1)
    return [...set].sort((a, b) => a - b)
  }, [detail])

  const activeSeason = season ?? seasons[0] ?? null
  const episodes = useMemo(
    () => (detail ? detail.episodes.filter((e) => (e.season ?? 1) === activeSeason) : []),
    [detail, activeSeason],
  )

  // Prefer the full meta response, but fall back to the grid item's fields so
  // the header stays populated while `detail` is still loading.
  const rating = detail?.rating ?? item.rating ?? null
  const genres = detail?.genres?.length ? detail.genres : (item.genres ?? [])

  const episodeRows: CatalogEpisode[][] = []
  for (let i = 0; i < episodes.length; i += EPISODE_COLS) {
    episodeRows.push(episodes.slice(i, i + EPISODE_COLS))
  }

  const rows = [
    seasons.map((value) => `season-${value}`),
    ...episodeRows.map((row) => row.map((episode) => `ep-${episode.id}`)),
  ]
  useScopeLayout("root", { mode: "grid", rows })

  // Route focus to the first episode of the selected season once loaded.
  useEffect(() => {
    if (loading || error) return
    if (episodes.length > 0) void setFocus(`ep-${episodes[0].id}`)
    else if (seasons.length > 0) void setFocus(`season-${seasons[0]}`)
  }, [loading, error, activeSeason, episodes, seasons])

  useBackKey(onBack)

  const playEpisode = useCallback(
    async (episode: CatalogEpisode) => {
      if (!detail) return
      setResolving(true)
      setResolveError(null)
      try {
        const resolved = await resolveCatalogStream({
          imdb_id: detail.imdb_id,
          media_type: "series",
          season: episode.season,
          episode: episode.episode,
          title: detail.name,
          year: detail.year,
        })
        const label =
          episode.season != null && episode.episode != null
            ? `${detail.name} · S${episode.season} E${episode.episode}`
            : detail.name
        onPlay({
          key: episode.id,
          title: label,
          stream_url: resolved.stream_url,
          stream: resolved.stream,
          poster_url: detail.poster_url,
          backdrop_url: detail.backdrop_url,
          media_id: null,
          resume: resolved.resume,
          catalog: {
            imdb_id: detail.imdb_id,
            media_type: "series",
            title: detail.name,
            poster_url: detail.poster_url,
            backdrop_url: detail.backdrop_url,
            year: detail.year,
            season: episode.season,
            episode: episode.episode,
          },
        })
      } catch {
        setResolveError("No playable stream found for this episode. Try another one.")
      } finally {
        setResolving(false)
      }
    },
    [detail, onPlay],
  )

  return (
    <div className="detail">
      <div
        className="detail__backdrop"
        style={item.backdrop_url ? { backgroundImage: `url("${item.backdrop_url}")` } : undefined}
      />
      <div className="detail__dim" />

      <div className="detail__content">
        <h1 className="detail__title">{item.name}</h1>
        <div className="detail__badges">
          {rating != null && <RatingBadge source="imdb" value={rating} />}
          {detail?.tmdb_rating != null && (
            <RatingBadge source="tmdb" value={detail.tmdb_rating} />
          )}
          {item.year != null && <span className="badge">{item.year}</span>}
          <span className="badge">Series</span>
          {detail?.runtime && <span className="badge">{detail.runtime}</span>}
          {genres.map((genre) => (
            <span key={genre} className="badge badge--genre">
              {genre}
            </span>
          ))}
          {detail && <span className="badge">{detail.episodes.length} episodes</span>}
        </div>
        {item.description && <p className="detail__overview">{item.description}</p>}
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

        {loading && <p className="detail__status">Loading episodes…</p>}
        {error && <p className="detail__status">Could not load episodes for this series.</p>}

        {!loading && !error && seasons.length > 0 && (
          <>
            <div className="detail__seasons" aria-label="Seasons">
              {seasons.map((value) => (
                <SeasonChip
                  key={value}
                  value={value}
                  active={value === activeSeason}
                  onSelect={() => {
                    setSeason(value)
                    const first = detail?.episodes.find((e) => (e.season ?? 1) === value)
                    if (first) void setFocus(`ep-${first.id}`)
                  }}
                />
              ))}
            </div>

            <div className="detail__episodes" aria-label="Episodes">
              {episodeRows.map((row, rowIndex) => (
                <div className="detail__episode-row" key={rowIndex}>
                  {row.map((episode, colIndex) => (
                    <EpisodeCard
                      key={episode.id}
                      episode={episode}
                      isFirst={colIndex === 0}
                      isLast={colIndex === row.length - 1}
                      onSelect={playEpisode}
                    />
                  ))}
                </div>
              ))}
            </div>
          </>
        )}

        {!loading && !error && seasons.length === 0 && (
          <p className="detail__status">No episode information is available for this title.</p>
        )}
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

function SeasonChip({
  value,
  active,
  onSelect,
}: {
  value: number
  active: boolean
  onSelect: () => void
}) {
  const { ref, focused } = useFocusable({
    focusKey: `season-${value}`,
    onEnterPress: onSelect,
    accessibilityLabel: `Season ${value}`,
  })
  return (
    <button
      ref={ref}
      type="button"
      data-focused={focused}
      data-active={active}
      className="season-chip tv-focusable"
      aria-label={`Season ${value}`}
      onClick={onSelect}
    >
      Season {value}
    </button>
  )
}

function EpisodeCard({
  episode,
  isFirst,
  isLast,
  onSelect,
}: {
  episode: CatalogEpisode
  isFirst: boolean
  isLast: boolean
  onSelect: (episode: CatalogEpisode) => void
}) {
  const { ref, focused } = useFocusable<CatalogEpisode, HTMLDivElement>({
    focusKey: `ep-${episode.id}`,
    extraProps: episode,
    onEnterPress: (value) => onSelect(value),
    onArrowPress: (direction) => {
      if (direction === "left" && isFirst) return false
      if (direction === "right" && isLast) return false
      return true
    },
    accessibilityLabel: episode.title,
  })

  const label =
    episode.episode != null ? `E${episode.episode} · ${episode.title}` : episode.title

  return (
    <div
      ref={ref}
      data-focused={focused}
      className="episode-card tv-focusable"
      role="button"
      tabIndex={-1}
      aria-label={label}
      onClick={() => onSelect(episode)}
    >
      <Artwork className="episode-card__thumb" src={episode.thumbnail} title={episode.title}>
        <svg className="episode-card__play" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M8 5v14l11-7z" fill="currentColor" />
        </svg>
      </Artwork>
      <div className="episode-card__label">{label}</div>
    </div>
  )
}
