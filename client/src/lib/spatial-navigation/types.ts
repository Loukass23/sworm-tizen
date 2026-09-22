import type { RefObject } from "react"

/** Cardinal directions driven by the TV remote D-pad. */
export type Direction = "up" | "down" | "left" | "right"

/**
 * Options accepted by {@link useFocusable}. All callbacks are optional so the
 * `Focusable` component can be used purely for focus styling.
 */
export interface FocusableOptions {
  /** Stable identifier used for programmatic focus (`focusKey("play")`). */
  focusKey?: string
  /** Fired when the select/OK key is pressed while this node is focused. */
  onEnterPress?: () => void
  /** Fired when the node receives focus. */
  onFocus?: () => void
  /** Fired when the node loses focus. */
  onBlur?: () => void
  /** Fired when the back key is pressed while this node is focused. */
  onBackPress?: () => void
  /** When `true` the node is skipped by directional navigation. */
  disabled?: boolean
  /** When `true` the node takes focus on mount if nothing else is focused. */
  autoFocus?: boolean
}

/** Value returned by {@link useFocusable}. */
export interface UseFocusableResult<T extends HTMLElement = HTMLDivElement> {
  /** Attach to the focusable DOM node. */
  ref: RefObject<T | null>
  /** Whether the node currently owns focus. */
  focused: boolean
  /** Imperatively move focus to the node. */
  setFocus: () => void
}

/** Render state passed to function children of `<Focusable>`. */
export interface FocusableRenderState {
  focused: boolean
}
