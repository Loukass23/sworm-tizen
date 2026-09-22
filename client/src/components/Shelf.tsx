import { memo } from "react"
import { FocusableCard } from "./FocusableCard"
import type { MediaSummary } from "@/lib/api"

interface ShelfProps {
  title: string
  items: MediaSummary[]
  onFocusItem: (item: MediaSummary) => void
  onSelect: (item: MediaSummary) => void
}

/**
 * A horizontal carousel of cards. Memoized so a Hero backdrop update never
 * re-renders the shelf or its children — the props are referentially stable.
 */
export const Shelf = memo(function Shelf({ title, items, onFocusItem, onSelect }: ShelfProps) {
  return (
    <section className="shelf">
      <h2 className="shelf__title">{title}</h2>
      <div className="shelf__row">
        {items.map((item) => (
          <FocusableCard key={item.id} item={item} onFocusItem={onFocusItem} onSelect={onSelect} />
        ))}
      </div>
    </section>
  )
})
