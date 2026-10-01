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
  onFocusItem: (item: CatalogItem, index: number) => void
  onSelect: (item: CatalogItem) => void
}

const PRESS_FEEDBACK_MS = 180

/**
 * A D-pad navigable catalog card.
 *
 * Memoized so that a Hero backdrop update (dispatched on focus) never
 * reconciles the catalogue grid — only the newly focused card re-renders.
 *
 * Scroll containment is handled by the owning `Shelf`, which pans its row track
 * with `translate3d` from the focused index. Left/Right is clamped at the row
 * edges so focus can never leak diagonally into a neighbouring shelf.
 */
export const FocusableCard = memo(function FocusableCard({
  item,
  index,
  isFirst,
  isLast,
  onFocusItem,
  onSelect,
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

  const { ref, focused } = useFocusable<CatalogItem, HTMLDivElement>({
    focusKey: catalogFocusKey(item),
    extraProps: item,
    onFocus: (_layout, value) => onFocusItem(value, index),
    onEnterPress: (value) => handleSelect(value),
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
      className="card tv-focusable"
      role="button"
      tabIndex={-1}
      aria-label={item.name}
      aria-pressed={pressed}
    >
      <Artwork className="card__poster" src={item.poster_url} title={item.name}>
        <svg className="card__play" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M8 5v14l11-7z" fill="currentColor" />
        </svg>
      </Artwork>
      <div className="card__title">{item.name}</div>
      <div className="card__badges">
        {item.rating != null && (
          <span className="badge badge--rating">★ {item.rating.toFixed(1)}</span>
        )}
        {item.year != null && <span className="badge">{item.year}</span>}
        {item.media_type === "series" && <span className="badge">Series</span>}
      </div>
    </div>
  )
})
