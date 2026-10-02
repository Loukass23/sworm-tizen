import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
} from "react"
import { FocusableCard } from "./FocusableCard"
import type { CatalogItem } from "@/lib/api"
import { catalogFocusKey } from "@/lib/keys"
import {
  CARD_GAP,
  CARD_WIDTH,
  WIDE_CARD_GAP,
  WIDE_CARD_WIDTH,
  computePanLayout,
} from "@/lib/layout"
import { useRafCallback } from "@/lib/raf"

interface ShelfProps {
  title: string
  items: CatalogItem[]
  /**
   * Card shape. `poster` (default) is Harbor's 2:3 rail card; `wide` is the
   * 16:9 Continue Watching card.
   */
  variant?: "poster" | "wide"
  /** Rail scope for focus keys, so duplicate titles across rows stay distinct. */
  rowId?: string
  /** Focus key to restore focus to on mount (e.g. the card that launched playback). */
  initialFocusedKey?: string | null
  onFocusItem: (item: CatalogItem) => void
  onSelect: (item: CatalogItem) => void
  /** Held Enter on a card — opens the action menu. */
  onLongPress?: (item: CatalogItem) => void
}

/**
 * A horizontal carousel of catalog cards.
 *
 * Performance contract (Phase 1 — Kroma):
 *  * The row track is moved with a single `translate3d` — never `scrollLeft`.
 *  * The pan offset is derived purely from the focused index + measured
 *    viewport, then committed inside one coalescing `requestAnimationFrame`.
 *  * Only the visible window (+ overscan) is mounted. Unmounting the offscreen
 *    slice also releases its `<img>` nodes (VRAM bound); focus keys derive from
 *    the item id, so window shifts never change a card's identity.
 *
 * Focus memory (Phase 4): `focusedIndex` lives in this component, so moving
 * focus vertically between rows preserves each row's horizontal position.
 *
 * Memoized so a Hero backdrop update never re-renders the catalogue.
 */
export const Shelf = memo(function Shelf({
  title,
  items,
  variant = "poster",
  rowId = "",
  initialFocusedKey,
  onFocusItem,
  onSelect,
  onLongPress,
}: ShelfProps) {
  const rowRef = useRef<HTMLDivElement>(null)
  const trackRef = useRef<HTMLDivElement>(null)
  const cardWidth = variant === "wide" ? WIDE_CARD_WIDTH : CARD_WIDTH
  const cardGap = variant === "wide" ? WIDE_CARD_GAP : CARD_GAP

  const [focusedIndex, setFocusedIndex] = useState(() => {
    if (!initialFocusedKey) return 0
    const index = items.findIndex((item) => catalogFocusKey(item, rowId) === initialFocusedKey)
    return index >= 0 ? index : 0
  })
  const [viewportWidth, setViewportWidth] = useState(0)
  const schedule = useRafCallback()

  // Measure the visible row width once mounted and on every resize.
  useLayoutEffect(() => {
    const row = rowRef.current
    if (!row) return
    const update = () => setViewportWidth(row.clientWidth)
    update()
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", update)
      return () => window.removeEventListener("resize", update)
    }
    const observer = new ResizeObserver(update)
    observer.observe(row)
    return () => observer.disconnect()
  }, [])

  // Stable handler keeps `FocusableCard` memoization intact on focus churn.
  const handleFocus = useCallback(
    (item: CatalogItem, index: number) => {
      setFocusedIndex(index)
      onFocusItem(item)
      // Reveal the row whenever a card in it takes focus — not only when the
      // column changes — so moving down into an off-screen rail scrolls it in.
      // (Gating on the index alone left rows already at column 0 stuck below
      // the fold on Home/Movies.)
      rowRef.current?.scrollIntoView({ block: "nearest", inline: "nearest" })
    },
    [onFocusItem],
  )

  const { offset, start, end } = computePanLayout(
    items.length > 0 ? Math.min(focusedIndex, items.length - 1) : 0,
    items.length,
    viewportWidth,
    cardWidth,
    cardGap,
  )
  const windowItems = start <= end ? items.slice(start, end + 1) : []

  // Single rAF commit for the horizontal pan; the vertical reveal is driven by
  // `handleFocus` so it fires on focus gain regardless of column.
  useEffect(() => {
    schedule(() => {
      const track = trackRef.current
      if (track) {
        const step = cardWidth + cardGap
        const tx = start * step - offset
        track.style.transform = `translate3d(${tx}px, 0, 0)`
      }
    })
  }, [start, offset, items.length, schedule, cardWidth, cardGap])

  const shelfStyle = {
    "--card-w": `${cardWidth}px`,
    "--card-gap": `${cardGap}px`,
  } as CSSProperties

  return (
    <section
      className={`shelf${variant === "wide" ? " shelf--wide" : ""}`}
      style={shelfStyle}
      aria-label={title}
    >
      <h2 className="shelf__title">{title}</h2>
      <div ref={rowRef} className="shelf__row">
        <div ref={trackRef} className="shelf__track">
          {windowItems.map((item, i) => (
            <FocusableCard
              key={item.imdb_id}
              item={item}
              index={start + i}
              isFirst={start + i === 0}
              isLast={start + i === items.length - 1}
              rowId={rowId}
              onFocusItem={handleFocus}
              onSelect={onSelect}
              onLongPress={onLongPress}
            />
          ))}
        </div>
      </div>
    </section>
  )
})
