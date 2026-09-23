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
  updateAllLayouts,
  FocusContext,
  useFocusable,
} from "@noriginmedia/norigin-spatial-navigation"
export type { FocusDetails } from "@noriginmedia/norigin-spatial-navigation"

const BACK_KEYS = new Set(["Escape", "GoBack"])
const BACK_KEY_CODES = new Set([8, 27, 461, 10009])

interface TizenHwKeyEvent extends Event {
  keyName?: string
}

/**
 * Registers a global handler for the hardware "back"/Return key across
 * platforms:
 *  * Tizen fires both a `keydown` with keyCode 10009 and a dedicated
 *    `tizenhwkey` event (`keyName === "back"`), so both are bound.
 *  * webOS (461), browser Escape and Backspace are covered for desktop debug.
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
    const onHwKey = (event: Event) => {
      if ((event as TizenHwKeyEvent).keyName === "back") {
        event.preventDefault()
        handlerRef.current()
      }
    }
    window.addEventListener("keydown", onKeyDown)
    window.addEventListener("tizenhwkey", onHwKey as EventListener)
    return () => {
      window.removeEventListener("keydown", onKeyDown)
      window.removeEventListener("tizenhwkey", onHwKey as EventListener)
    }
  }, [])
}

const INFO_KEYS = new Set(["Info"])
// Samsung's remote "INFO" key reports keyCode 457 on Tizen.
const INFO_KEY_CODES = new Set([457])

/**
 * Registers a global handler for the hardware "INFO" key. Tizen remotes fire a
 * `keydown` with keyCode 457 (and the DOM key value `"Info"` on some models).
 */
export function useInfoKey(handler: () => void): void {
  const handlerRef = useRef(handler)

  useEffect(() => {
    handlerRef.current = handler
  }, [handler])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (INFO_KEYS.has(event.key) || INFO_KEY_CODES.has(event.keyCode)) {
        event.preventDefault()
        event.stopPropagation()
        handlerRef.current()
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [])
}
