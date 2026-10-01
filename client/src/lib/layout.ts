/**
 * Shared shelf geometry.
 *
 * These constants are the single source of truth for card metrics and are
 * pushed into CSS custom properties (`--card-w`, `--card-gap`) by `Shelf`, so
 * the JS pan math and the CSS box model can never drift apart.
 *
 * Panning never touches `left` / `top` / `margin` / `scrollLeft`; `Shelf`
 * writes a single `translate3d` on the row track using the values computed here.
 */

/*
 * Harbor-style geometry. Harbor's rails are built from 2:3 poster cards; only
 * Continue Watching uses 16:9 "wide" cards. Both shapes flow through the same
 * virtualized `Shelf`, so the widths are passed into the pan math explicitly
 * rather than baked into a single constant.
 */
export const CARD_WIDTH = 270
export const CARD_HEIGHT = 405
export const CARD_GAP = 22

/** Continue Watching shape (Harbor's 16:9 continue card). */
export const WIDE_CARD_WIDTH = 540
export const WIDE_CARD_GAP = 24

export const CARD_STEP = CARD_WIDTH + CARD_GAP
export const SHELF_PADDING = 88

/** Extra cards kept mounted on each side of the visible window. */
export const OVERSCAN = 4

export interface PanLayout {
  /** Content-space offset (px) that should sit at the left edge of the viewport. */
  offset: number
  /** First rendered item index (inclusive). */
  start: number
  /** Last rendered item index (inclusive). */
  end: number
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max)
}

/**
 * Compute the pan offset and the virtualized window for a shelf.
 *
 * The focused card is centred when possible and clamped at the ends, which is
 * deterministic (no dependence on the previous offset) and avoids re-layout.
 * The rendered window is derived from the resulting offset + overscan so focus
 * keys stay stable across window shifts (`card-<id>` never changes).
 */
export function computePanLayout(
  focusedIndex: number,
  itemCount: number,
  viewportWidth: number,
  cardWidth: number = CARD_WIDTH,
  cardGap: number = CARD_GAP,
): PanLayout {
  const step = cardWidth + cardGap
  const viewport = Math.max(0, viewportWidth)
  const contentWidth = itemCount > 0 ? itemCount * step - cardGap : 0
  const maxOffset = Math.max(0, contentWidth - viewport)

  const centered = focusedIndex * step - Math.max(0, (viewport - cardWidth) / 2)
  const offset = clamp(centered, 0, maxOffset)

  const start = Math.max(0, Math.floor(offset / step) - OVERSCAN)
  const viewRight = offset + viewport
  let end = Math.ceil(viewRight / step) + OVERSCAN
  if (viewport <= 0) end = OVERSCAN
  end = Math.min(itemCount - 1, end)
  if (end < start) end = start

  return { offset, start, end }
}
