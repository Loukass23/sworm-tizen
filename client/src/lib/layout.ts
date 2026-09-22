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

export const CARD_WIDTH = 280
export const CARD_GAP = 20
export const CARD_STEP = CARD_WIDTH + CARD_GAP
export const SHELF_PADDING = 72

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
): PanLayout {
  const viewport = Math.max(0, viewportWidth)
  const contentWidth = itemCount > 0 ? itemCount * CARD_STEP - CARD_GAP : 0
  const maxOffset = Math.max(0, contentWidth - viewport)

  const centered = focusedIndex * CARD_STEP - Math.max(0, (viewport - CARD_WIDTH) / 2)
  const offset = clamp(centered, 0, maxOffset)

  const start = Math.max(0, Math.floor(offset / CARD_STEP) - OVERSCAN)
  const viewRight = offset + viewport
  let end = Math.ceil(viewRight / CARD_STEP) + OVERSCAN
  if (viewport <= 0) end = OVERSCAN
  end = Math.min(itemCount - 1, end)
  if (end < start) end = start

  return { offset, start, end }
}
