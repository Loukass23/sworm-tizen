import { memo, useEffect } from "react"
import { useFocusable } from "@/lib/navigation"
import type { MediaSummary } from "@/lib/api"
import { formatDuration, heroGradient, progressPercent } from "@/lib/theme"

interface FocusableCardProps {
  item: MediaSummary
  onFocusItem: (item: MediaSummary) => void
  onSelect: (item: MediaSummary) => void
}

/**
 * A D-pad navigable media card.
 *
 * Memoized so that a Hero backdrop update (dispatched on focus) never
 * reconciles the catalog grid — only the newly focused card re-renders.
 */
export const FocusableCard = memo(function FocusableCard({
  item,
  onFocusItem,
  onSelect,
}: FocusableCardProps) {
  const { ref, focused } = useFocusable<MediaSummary, HTMLDivElement>({
    focusKey: `card-${item.id}`,
    extraProps: item,
    onFocus: (_layout, media) => onFocusItem(media),
    onEnterPress: (media) => onSelect(media),
    accessibilityLabel: item.title,
  })

  // Keep the focused card visible within its horizontally scrollable shelf.
  useEffect(() => {
    if (focused) {
      ref.current?.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "auto" })
    }
  }, [focused, ref])

  const isEpisode = item.kind === "episode"
  const headline = isEpisode && item.series_title ? item.series_title : item.title
  const episodeLabel =
    isEpisode && item.season_number != null && item.episode_number != null
      ? `S${item.season_number} · E${item.episode_number}`
      : undefined

  return (
    <div ref={ref} data-focused={focused} className="card tv-focusable">
      <div className="card__poster" style={{ background: heroGradient(headline) }}>
        {item.progress && !item.progress.completed && (
          <div className="card__progress">
            <div className="card__progress-fill" style={{ width: `${progressPercent(item.progress)}%` }} />
          </div>
        )}
        <svg className="card__play" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M8 5v14l11-7z" fill="currentColor" />
        </svg>
      </div>
      <div className="card__title">{headline}</div>
      <div className="card__badges">
        {episodeLabel && <span className="badge">{episodeLabel}</span>}
        {item.resolution && <span className="badge">{item.resolution}</span>}
        {item.year != null && <span className="badge">{item.year}</span>}
        {item.duration_ms != null && <span className="badge">{formatDuration(item.duration_ms)}</span>}
      </div>
    </div>
  )
})
