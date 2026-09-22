import type { MediaSummary } from "@/lib/api"
import { heroGradient } from "@/lib/theme"

interface HeroProps {
  item: MediaSummary | null
}

/**
 * Full-bleed spotlight backdrop. Mirrors the currently focused card.
 *
 * The backdrop is a cheap, pre-rendered gradient (opacity-faded, no
 * backdrop-filter blur) so focus moves never trigger a blur repaint. Swapping
 * in real imagery from module providers in Phase 3 only changes the
 * `background` source, not this component's shape.
 */
export function Hero({ item }: HeroProps) {
  return (
    <div className="hero" aria-hidden="true">
      <div
        className="hero__backdrop"
        style={{ background: heroGradient(item?.title ?? "Sworm") }}
      />
      <div className="hero__dim" />
    </div>
  )
}
