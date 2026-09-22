import { useCallback, useEffect, useMemo, useRef, type ReactNode } from "react"
import { SpatialNavigationContext, type SpatialNavigationApi } from "./context"
import { directionalDistance, isInDirection, rectOf } from "./geometry"
import type { Direction } from "./types"

const FOCUSABLE_SELECTOR = '[data-focusable="true"]:not([data-disabled="true"])'
const TEXT_INPUT_TAGS = new Set(["INPUT", "TEXTAREA", "SELECT"])

type ResolvedKey = Direction | "enter" | "back"

interface KeyEventLike {
  key: string
  keyCode: number
}

/**
 * Maps a DOM key event to a navigation intent. Handles both the standard
 * browser codes and the physical Tizen (10009) / WebOS (461) back keys.
 */
function resolveKey(event: KeyEventLike): ResolvedKey | null {
  switch (event.key) {
    case "ArrowLeft":
      return "left"
    case "ArrowRight":
      return "right"
    case "ArrowUp":
      return "up"
    case "ArrowDown":
      return "down"
    case "Enter":
      return "enter"
    case "Escape":
    case "GoBack":
      return "back"
  }
  switch (event.keyCode) {
    case 37:
      return "left"
    case 38:
      return "up"
    case 39:
      return "right"
    case 40:
      return "down"
    case 13:
      return "enter"
    case 10009:
    case 461:
      return "back"
  }
  return null
}

function isTextEditingElement(element: Element | null): boolean {
  if (!(element instanceof HTMLElement)) return false
  return TEXT_INPUT_TAGS.has(element.tagName) || element.isContentEditable
}

export interface SpatialNavigationProviderProps {
  children: ReactNode
  /** Focus the first focusable node once mounted. Defaults to `true`. */
  autoFocus?: boolean
  /** Back-key handler. If omitted, the back key is left to the platform (exits the app). */
  onBack?: () => void
}

/**
 * Root of the spatial-navigation architecture.
 *
 * The provider never stores focus in React state, so moving focus does not
 * re-render the tree. It reads all candidate rectangles in a single batch
 * before any focus write, avoiding interleaved read/write layout thrashing —
 * a hard requirement for single-threaded TV WebKit engines.
 */
export function SpatialNavigationProvider({
  children,
  autoFocus = true,
  onBack,
}: SpatialNavigationProviderProps) {
  const rootRef = useRef<HTMLDivElement>(null)
  const lastFocusedRef = useRef<HTMLElement | null>(null)
  const onBackRef = useRef(onBack)
  onBackRef.current = onBack

  const getRoot = useCallback((): ParentNode => rootRef.current ?? document, [])

  const isFocusable = useCallback((element: EventTarget | null): element is HTMLElement => {
    return element instanceof HTMLElement && element.matches(FOCUSABLE_SELECTOR)
  }, [])

  const getFocusables = useCallback((): HTMLElement[] => {
    const nodes = getRoot().querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)
    const focusables: HTMLElement[] = []
    nodes.forEach((node) => {
      const rect = node.getBoundingClientRect()
      if (rect.width > 0 && rect.height > 0) focusables.push(node)
    })
    return focusables
  }, [getRoot])

  const focusElement = useCallback((element: HTMLElement) => {
    element.focus({ preventScroll: true })
    element.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "auto" })
  }, [])

  const focusDirection = useCallback(
    (direction: Direction): boolean => {
      const focusables = getFocusables()
      if (focusables.length === 0) return false

      const active = document.activeElement
      const anchor = isFocusable(active)
        ? active
        : lastFocusedRef.current?.isConnected
          ? lastFocusedRef.current
          : null

      if (!anchor) {
        const fallback =
          focusables.find((node) => node.dataset.autofocus === "true") ?? focusables[0]
        focusElement(fallback)
        return true
      }

      const fromRect = rectOf(anchor)
      let best: HTMLElement | null = null
      let bestScore = Number.POSITIVE_INFINITY

      for (const candidate of focusables) {
        if (candidate === anchor || anchor.contains(candidate)) continue
        const rect = rectOf(candidate)
        if (!isInDirection(fromRect, rect, direction)) continue
        const score = directionalDistance(fromRect, rect, direction)
        if (score < bestScore) {
          bestScore = score
          best = candidate
        }
      }

      if (!best) return false
      focusElement(best)
      return true
    },
    [focusElement, getFocusables, isFocusable],
  )

  const focusKey = useCallback(
    (key: string): boolean => {
      const target = getRoot().querySelector<HTMLElement>(`[data-focus-key="${CSS.escape(key)}"]`)
      if (!target || target.matches('[data-disabled="true"]')) return false
      focusElement(target)
      return true
    },
    [focusElement, getRoot],
  )

  const getFocusedKey = useCallback((): string | null => {
    const active = document.activeElement
    if (!isFocusable(active)) return null
    return active.dataset.focusKey ?? null
  }, [isFocusable])

  const restoreFocus = useCallback((): boolean => {
    const remembered = lastFocusedRef.current
    if (remembered?.isConnected && !remembered.matches('[data-disabled="true"]')) {
      focusElement(remembered)
      return true
    }
    const focusables = getFocusables()
    if (focusables.length === 0) return false
    focusElement(focusables.find((node) => node.dataset.autofocus === "true") ?? focusables[0])
    return true
  }, [focusElement, getFocusables])

  const api = useMemo<SpatialNavigationApi>(
    () => ({ focusDirection, focusKey, getFocusedKey, restoreFocus }),
    [focusDirection, focusKey, getFocusedKey, restoreFocus],
  )

  useEffect(() => {
    const handleFocusIn = (event: FocusEvent) => {
      if (isFocusable(event.target)) lastFocusedRef.current = event.target
    }
    document.addEventListener("focusin", handleFocusIn)
    return () => document.removeEventListener("focusin", handleFocusIn)
  }, [isFocusable])

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      const active = document.activeElement
      const resolved = resolveKey(event)
      if (!resolved) return

      if (resolved === "back") {
        if (isTextEditingElement(active)) return
        if (onBackRef.current) {
          event.preventDefault()
          onBackRef.current()
        }
        return
      }

      if (resolved === "enter") {
        // Nodes with an `onEnterPress` handler stop propagation before this
        // document-level listener runs, so this only fires for plain onClick nodes.
        if (isFocusable(active)) {
          event.preventDefault()
          active.click()
        }
        return
      }

      // Directional move. Inside a text field, leave left/right to the caret.
      if (isTextEditingElement(active) && (resolved === "left" || resolved === "right")) return
      event.preventDefault()
      focusDirection(resolved)
    }

    document.addEventListener("keydown", handleKeyDown)
    return () => document.removeEventListener("keydown", handleKeyDown)
  }, [focusDirection, isFocusable])

  useEffect(() => {
    if (!autoFocus) return
    const frame = requestAnimationFrame(() => {
      if (!isFocusable(document.activeElement)) restoreFocus()
    })
    return () => cancelAnimationFrame(frame)
  }, [autoFocus, isFocusable, restoreFocus])

  return (
    <SpatialNavigationContext.Provider value={api}>
      <div ref={rootRef} className="tv-root">
        {children}
      </div>
    </SpatialNavigationContext.Provider>
  )
}
