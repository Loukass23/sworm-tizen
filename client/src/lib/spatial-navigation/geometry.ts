import type { Direction } from "./types"

/** Axis-aligned bounding box in viewport coordinates. */
export interface Rect {
  left: number
  top: number
  right: number
  bottom: number
}

interface Point {
  x: number
  y: number
}

/** Weight applied to off-axis drift so aligned neighbours always win. */
const OFF_AXIS_PENALTY = 2.5

export function rectOf(element: Element): Rect {
  const rect = element.getBoundingClientRect()
  return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom }
}

export function centerOf(rect: Rect): Point {
  return { x: (rect.left + rect.right) / 2, y: (rect.top + rect.bottom) / 2 }
}

/** True when `to`'s centre lies on the requested side of `from`'s centre. */
export function isInDirection(from: Rect, to: Rect, direction: Direction): boolean {
  const a = centerOf(from)
  const b = centerOf(to)
  switch (direction) {
    case "left":
      return b.x < a.x
    case "right":
      return b.x > a.x
    case "up":
      return b.y < a.y
    case "down":
      return b.y > a.y
  }
}

/**
 * Weighted distance used to pick the closest neighbour in a direction.
 * Lower is better. The primary axis dominates; orthogonal misalignment is
 * penalised so the algorithm prefers straight-line moves over diagonals.
 */
export function directionalDistance(from: Rect, to: Rect, direction: Direction): number {
  const a = centerOf(from)
  const b = centerOf(to)
  const horizontal = direction === "left" || direction === "right"
  const primary = horizontal ? Math.abs(b.x - a.x) : Math.abs(b.y - a.y)
  const offAxis = horizontal ? Math.abs(b.y - a.y) : Math.abs(b.x - a.x)
  return primary + offAxis * OFF_AXIS_PENALTY
}
