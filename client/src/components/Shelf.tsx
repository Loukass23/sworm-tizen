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
import type { MediaSummary } from "@/lib/api"
import { CARD_GAP, CARD_STEP, CARD_WIDTH, computePanLayout } from "@/lib/layout"
import { useRafCallback } from "@/lib/raf"

interface ShelfProps {
  title: string
  items: MediaSummary[]
  /** Item id to restore focus to on mount (e.g. the card that launched playback). */
  initialFocusedId?: number | null
  onFocusItem: (item: MediaSummary) => void
  onSelect: (item: MediaSummary) => void
}

/**
 * A horizontal carousel of cards.
 *
 * Performance contract (Phase 1 — Kroma):
 *  * The row track is moved with a single `translate3d` — never `scrollLeft`.
 *  * The pan offset is derived purely from the focused index + measured
 *    viewport, then committed inside one coalescing `requestAnimationFrame`.
 *  * Only the visible window (+ overscan) is mounted. Unmounting the offscreen
 *    slice also releases its `<img>` nodes (VRAM bound); focus keys derive from
 *    the item id, so window shifts never change a card's identity.
 *  * Far-offscreen shelves opt into `content-visibility: auto` (with an
 *    intrinsic size) to skip layout/paint entirely.
 *
 * Focus memory (Phase 4): `focusedIndex` lives in this component, so moving
 * focus vertically between rows preserves each row's horizontal position. The
 * index is seeded from `initialFocusedId` when returning from the player.
 *
 * Memoized so a Hero backdrop update never re-renders the catalogue.
 */
export const Shelf = memo(function Shelf({
  title,
  items,
  initialFocusedId,
  onFocusItem,
  onSelect,
}: ShelfProps) {
  const rowRef = useRef<HTMLDivElement>(null)
  const trackRef = useRef<HTMLDivElement>(null)
  const [focusedIndex, setFocusedIndex] = useState(() => {
    if (initialFocusedId == null) return 0
    const index = items.findIndex((item) => item.id === initialFocusedId)
    return index >= 0 ? index : 0
  })
  const [viewportWidth, setViewportWidth] = useState(0)
  const [deferred, setDeferred] = useState(false)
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

  // Defer far-offscreen shelves. The generous rootMargin keeps the active shelf
  // and its immediate neighbours laid out, so focus measurement is never lost.
  useEffect(() => {
    const shelf = rowRef.current?.closest(".shelf") as HTMLElement | null
    if (!shelf || typeof IntersectionObserver === "undefined") return
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) setDeferred(!entry.isIntersecting)
      },
      { rootMargin: "150% 0px 150% 0px" },
    )
    observer.observe(shelf)
    return () => observer.disconnect()
  }, [])

  // Stable handler keeps `FocusableCard` memoization intact on focus churn.
  const handleFocus = useCallback(
    (item: MediaSummary, index: number) => {
      setFocusedIndex(index)
      onFocusItem(item)
    },
    [onFocusItem],
  )

  const { offset, start, end } = computePanLayout(
    items.length > 0 ? Math.min(focusedIndex, items.length - 1) : 0,
    items.length,
    viewportWidth,
  )
  const windowItems = start <= end ? items.slice(start, end + 1) : []

  // Single rAF commit for both the pan transform and the vertical reveal.
  useEffect(() => {
    schedule(() => {
      const track = trackRef.current
      if (track) {
        const tx = start * CARD_STEP - offset
        track.style.transform = `translate3d(${tx}px, 0, 0)`
      }
      rowRef.current?.scrollIntoView({ block: "nearest", inline: "nearest" })
    })
  }, [start, offset, items.length, schedule])

  const shelfStyle = {
    "--card-w": `${CARD_WIDTH}px`,
    "--card-gap": `${CARD_GAP}px`,
  } as CSSProperties

  return (
    <section
      className={`shelf${deferred ? " is-deferred" : ""}`}
      style={shelfStyle}
      aria-label={title}
    >
      <h2 className="shelf__title">{title}</h2>
      <div ref={rowRef} className="shelf__row">
        <div ref={trackRef} className="shelf__track">
          {windowItems.map((item, i) => (
            <FocusableCard
              key={item.id}
              item={item}
              index={start + i}
              isFirst={start + i === 0}
              isLast={start + i === items.length - 1}
              onFocusItem={handleFocus}
              onSelect={onSelect}
            />
          ))}
        </div>
      </div>
    </section>
  )
})
