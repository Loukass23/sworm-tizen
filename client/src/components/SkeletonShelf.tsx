import type { CSSProperties } from "react"
import { CARD_WIDTH } from "@/lib/layout"

interface SkeletonShelfProps {
  title: string
  count?: number
}

/**
 * Placeholder shelf shown while the library loads. The shimmer is a
 * `translate3d` band animation — no CSS filters — so it stays compositor-only.
 */
export function SkeletonShelf({ title, count = 6 }: SkeletonShelfProps) {
  const style = { "--card-w": `${CARD_WIDTH}px` } as CSSProperties

  return (
    <section className="shelf" style={style} aria-hidden="true">
      <h2 className="shelf__title shelf__title--skeleton">{title}</h2>
      <div className="shelf__row">
        <div className="shelf__track">
          {Array.from({ length: count }, (_, index) => (
            <div key={index} className="card card--skeleton">
              <div className="card__poster">
                <div className="card__shimmer" />
              </div>
              <div className="skeleton-line" />
              <div className="skeleton-line skeleton-line--short" />
            </div>
          ))}
        </div>
      </div>
    </section>
  )
}
