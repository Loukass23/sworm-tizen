import { useEffect, useRef, useState, type CSSProperties } from "react"
import type { CatalogItem } from "@/lib/api"
import { heroGradient } from "@/lib/theme"
import { useDebouncedValue } from "@/lib/useDebouncedValue"

interface HeroProps {
  item: CatalogItem | null
}

/** How long the focused item must be stable before the backdrop swaps. */
const HERO_DEBOUNCE_MS = 300
/** Must match the `.hero__layer` opacity transition in index.css. */
const HERO_TRANSITION_MS = 400

interface Layers {
  a: string | null
  b: string | null
  frontA: boolean
}

/**
 * Full-bleed spotlight backdrop mirrored from the focused card.
 *
 * Performance contract (Harbor):
 *  * The focused item is debounced by {@link HERO_DEBOUNCE_MS} so the image
 *    never swaps mid-scroll.
 *  * Exactly two layers are kept; a swap crossfades via `opacity` only (a
 *    compositor property). No `backdrop-filter`, no blur.
 *  * The outgoing backdrop URL is cleared once the crossfade ends, releasing
 *    its decoded bitmap and bounding VRAM to a single backdrop at rest.
 *  * The immediate (undebounced) backdrop is preloaded off-DOM so the debounced
 *    swap paints from cache.
 *  * A pre-rendered gradient (`hero__dim`) keeps the text legible.
 */
export function Hero({ item }: HeroProps) {
  const debounced = useDebouncedValue(item, HERO_DEBOUNCE_MS)
  const key = debounced?.imdb_id ?? null
  const url = debounced?.backdrop_url ?? null
  const title = debounced?.name ?? "SwormHarbor"

  const [layers, setLayers] = useState<Layers>(() => ({ a: url, b: null, frontA: true }))
  const lastKeyRef = useRef<string | null>(key)

  useEffect(() => {
    if (lastKeyRef.current === key) return
    lastKeyRef.current = key
    setLayers((prev) =>
      prev.frontA
        ? { a: prev.a, b: url, frontA: false }
        : { a: url, b: prev.b, frontA: true },
    )
  }, [key, url])

  // Release the hidden layer's image once the crossfade has settled.
  useEffect(() => {
    const id = window.setTimeout(() => {
      setLayers((prev) => {
        if (prev.frontA) {
          return prev.b === null ? prev : { ...prev, b: null }
        }
        return prev.a === null ? prev : { ...prev, a: null }
      })
    }, HERO_TRANSITION_MS + 60)
    return () => window.clearTimeout(id)
  }, [layers.a, layers.b, layers.frontA])

  // Preload the freshly focused backdrop so the debounced swap is instant.
  useEffect(() => {
    const next = item?.backdrop_url
    if (!next) return
    const image = new Image()
    image.decoding = "async"
    image.src = next
  }, [item?.backdrop_url])

  return (
    <div className="hero" aria-hidden="true">
      <div
        className="hero__layer"
        style={{
          ...layerStyle(layers.a, title),
          opacity: layers.frontA ? 1 : 0,
          transform: layers.frontA ? "translate3d(0, 0, 0)" : "translate3d(0, 10px, 0)",
        }}
      />
      <div
        className="hero__layer"
        style={{
          ...layerStyle(layers.b, title),
          opacity: layers.frontA ? 0 : 1,
          transform: layers.frontA ? "translate3d(0, 10px, 0)" : "translate3d(0, 0, 0)",
        }}
      />
      <div className="hero__dim" />
    </div>
  )
}

/** Remote backdrop when available, else the deterministic gradient fallback. */
function layerStyle(url: string | null, title: string): CSSProperties {
  if (url) {
    return { backgroundImage: `url("${url}")` }
  }
  return { background: heroGradient(title) }
}
