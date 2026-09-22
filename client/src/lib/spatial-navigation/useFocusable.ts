import { useCallback, useEffect, useRef, useState } from "react"
import type { FocusableOptions, UseFocusableResult } from "./types"

/**
 * Registers a DOM node as a spatial-navigation target.
 *
 * Focus state is component-local: only the focusable that gains or loses focus
 * re-renders, never the whole tree. Callbacks are read from a ref so changing
 * them does not rebind the DOM listeners.
 */
export function useFocusable<T extends HTMLElement = HTMLDivElement>(
  options: FocusableOptions = {},
): UseFocusableResult<T> {
  const { focusKey, disabled = false, autoFocus = false } = options
  const ref = useRef<T>(null)
  const [focused, setFocused] = useState(false)
  const optionsRef = useRef(options)
  optionsRef.current = options

  const setFocus = useCallback(() => {
    ref.current?.focus({ preventScroll: true })
  }, [])

  // Mark the node focusable and wire focus/enter listeners exactly once.
  useEffect(() => {
    const element = ref.current
    if (!element) return

    element.dataset.focusable = "true"
    if (!element.hasAttribute("tabindex")) element.tabIndex = -1

    const handleFocus = () => {
      setFocused(true)
      optionsRef.current.onFocus?.()
    }
    const handleBlur = () => {
      setFocused(false)
      optionsRef.current.onBlur?.()
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Enter" || event.keyCode === 13) {
        const { onEnterPress } = optionsRef.current
        if (onEnterPress) {
          event.preventDefault()
          event.stopPropagation()
          onEnterPress()
        }
      }
    }

    element.addEventListener("focus", handleFocus)
    element.addEventListener("blur", handleBlur)
    element.addEventListener("keydown", handleKeyDown)

    return () => {
      element.removeEventListener("focus", handleFocus)
      element.removeEventListener("blur", handleBlur)
      element.removeEventListener("keydown", handleKeyDown)
    }
  }, [])

  useEffect(() => {
    const element = ref.current
    if (!element) return
    if (focusKey) element.dataset.focusKey = focusKey
    else delete element.dataset.focusKey
  }, [focusKey])

  useEffect(() => {
    const element = ref.current
    if (!element) return
    if (disabled) element.dataset.disabled = "true"
    else delete element.dataset.disabled
  }, [disabled])

  useEffect(() => {
    if (!autoFocus || disabled) return
    const frame = requestAnimationFrame(() => ref.current?.focus({ preventScroll: true }))
    return () => cancelAnimationFrame(frame)
  }, [autoFocus, disabled])

  return { ref, focused, setFocus }
}
