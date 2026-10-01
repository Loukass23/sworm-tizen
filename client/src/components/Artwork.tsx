import { useState, type ReactNode } from "react"
import { heroGradient, titleInitial } from "@/lib/theme"

interface ArtworkProps {
  /** Remote image URL; missing or broken art falls back to a gradient + initial. */
  src: string | null | undefined
  /** Title used for the deterministic gradient and the fallback initial. */
  title: string
  /** Extra class for the poster box (the caller owns aspect ratio / radius). */
  className?: string
  /** Overlay content (e.g. the play glyph), rendered above the artwork. */
  children?: ReactNode
}

/**
 * Poster/backdrop art with a graceful fallback.
 *
 * The gradient (derived from the title) paints immediately, the shimmer shows
 * while the image decodes, and a missing or broken image keeps the gradient +
 * initial instead of leaving an empty box. Only `opacity` animates, and the
 * image node is only mounted when a URL exists.
 */
export function Artwork({ src, title, className, children }: ArtworkProps) {
  const [loaded, setLoaded] = useState(false)
  const [failed, setFailed] = useState(false)
  const showImage = Boolean(src) && !failed

  return (
    <div className={className} style={{ background: heroGradient(title) }}>
      {showImage && !loaded && <div className="card__shimmer" />}
      {showImage && (
        <img
          className="card__img"
          src={src ?? undefined}
          alt=""
          loading="lazy"
          decoding="async"
          data-loaded={loaded}
          onLoad={() => setLoaded(true)}
          onError={() => setFailed(true)}
        />
      )}
      <span className="artwork__initial" aria-hidden="true">
        {titleInitial(title)}
      </span>
      {children}
    </div>
  )
}
