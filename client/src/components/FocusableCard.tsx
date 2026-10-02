import { memo, useCallback, useEffect, useRef, useState } from "react"
import { useFocusable } from "@/lib/navigation"
import type { CatalogItem } from "@/lib/api"
import { catalogFocusKey } from "@/lib/keys"
import { Artwork } from "./Artwork"

interface FocusableCardProps {
  item: CatalogItem
  index: number
  isFirst: boolean
  isLast: boolean
  /** Rail scope so the same title in two rows gets two distinct focus keys. */
  rowId?: string
  onFocusItem: (item: CatalogItem, index: number) => void
  onSelect: (item: CatalogItem) => void
  /** Held Enter on the focused card — opens the action menu (Stremio-style). */
  onLongPress?: (item: CatalogItem) => void
}

const PRESS_FEEDBACK_MS = 180

/**
 * A D-pad navigable Harbor poster card.
 *
 * Memoized so that a Hero backdrop update (dispatched on focus) never
 * reconciles the catalogue grid — only the newly focused card re-renders.
 *
 * Scroll containment is handled by the owning `Shelf`, which pans its row track
 * with `translate3d` from the focused index. Left/Right is clamped at the row
 * edges so focus can never leak diagonally into a neighbouring shelf.
 *
 * A watched tick / favorite heart reflect the item's local state; a held Enter
 * invokes `onLongPress` (short Enter is the normal select).
 */
export const FocusableCard = memo(function FocusableCard({
  item,
  index,
  isFirst,
  isLast,
  rowId = "",
  onFocusItem,
  onSelect,
  onLongPress,
}: FocusableCardProps) {
  const [pressed, setPressed] = useState(false)
  const pressTimer = useRef<number | null>(null)

  useEffect(() => {
    return () => {
      if (pressTimer.current) window.clearTimeout(pressTimer.current)
    }
  }, [])

  const handleSelect = useCallback(
    (value: CatalogItem) => {
      setPressed(true)
      if (pressTimer.current) window.clearTimeout(pressTimer.current)
      pressTimer.current = window.setTimeout(() => setPressed(false), PRESS_FEEDBACK_MS)
      onSelect(value)
    },
    [onSelect],
  )

  const handleLongPress = useCallback(
    (value: CatalogItem) => {
      setPressed(false)
      onLongPress?.(value)
    },
    [onLongPress],
  )

  const { ref, focused } = useFocusable<CatalogItem, HTMLDivElement>({
    focusKey: catalogFocusKey(item, rowId),
    extraProps: item,
    onFocus: (_layout, value) => onFocusItem(value, index),
    onEnterPress: (value) => handleSelect(value),
    onLongPress: onLongPress ? (value) => handleLongPress(value) : undefined,
    onArrowPress: (direction) => {
      if (direction === "left" && isFirst) return false
      if (direction === "right" && isLast) return false
      return true
    },
    accessibilityLabel: item.name,
  })

  return (
    <div
      ref={ref}
      data-focused={focused}
      data-pressed={pressed}
      data-media-card=""
      className="card tv-focusable"
      role="button"
      tabIndex={-1}
      aria-label={item.name}
      aria-pressed={pressed}
    >
      <div className="card__frame">
        <Artwork className="card__poster" src={item.poster_url} title={item.name}>
          <div className="card__scrim" />
          {item.rating != null && (
            <span className="card__rating" title={`IMDb ${item.rating.toFixed(1)}`}>
              <svg viewBox="0 0 24 24" aria-hidden="true" className="card__rating-star">
                <path
                  d="M12 2.5l2.9 6.1 6.6.8-4.9 4.6 1.3 6.5-5.9-3.3-5.9 3.3 1.3-6.5-4.9-4.6 6.6-.8z"
                  fill="currentColor"
                />
              </svg>
              {item.rating.toFixed(1)}
            </span>
          )}
          {item.watched && (
            <span className="card__watched" data-watched="" title="Watched" aria-label="Watched">
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M9 16.2 4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4z" fill="currentColor" />
              </svg>
            </span>
          )}
          {item.favorite && (
            <span className="card__favorite" title="Favorite" aria-label="Favorite">
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path
                  d="M12 21s-7-4.35-9.33-8.36A5.5 5.5 0 0 1 12 5.5a5.5 5.5 0 0 1 9.33 7.14C19 16.65 12 21 12 21z"
                  fill="currentColor"
                />
              </svg>
            </span>
          )}
          <svg className="card__play" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M8 5v14l11-7z" fill="currentColor" />
          </svg>
        </Artwork>
        <div className="card__body">
          <div className="card__title">{item.name}</div>
          <div className="card__sub">
            {item.year != null && <span>{item.year}</span>}
            <span>{item.media_type === "series" ? "Series" : "Movie"}</span>
          </div>
        </div>
      </div>
    </div>
  )
})
