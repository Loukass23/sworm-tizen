import { useEffect, useRef } from "react"
import { init } from "@noriginmedia/norigin-spatial-navigation"

// Initialise the spatial-navigation service exactly once per application.
// Key handling (LRUD + Enter) is bound here; the back key is handled separately
// by `useBackKey` below because the v3 core no longer maps it by default.
init({
  debug: false,
  visualDebug: false,
})

export {
  setFocus,
  getCurrentFocusKey,
  FocusContext,
  useFocusable,
} from "@noriginmedia/norigin-spatial-navigation"
export type { FocusDetails } from "@noriginmedia/norigin-spatial-navigation"

const BACK_KEYS = new Set(["Escape", "GoBack"])
const BACK_KEY_CODES = new Set([8, 27, 461, 10009])

/**
 * Registers a global handler for the hardware "back" key. Supports the
 * standard browser Escape key plus Tizen (10009), webOS (461) and Backspace.
 */
export function useBackKey(handler: () => void): void {
  const handlerRef = useRef(handler)

  useEffect(() => {
    handlerRef.current = handler
  }, [handler])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (BACK_KEYS.has(event.key) || BACK_KEY_CODES.has(event.keyCode)) {
        event.preventDefault()
        event.stopPropagation()
        handlerRef.current()
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [])
}
