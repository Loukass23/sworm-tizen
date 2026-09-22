import { useCallback, useEffect, useRef } from "react"

/**
 * Coalescing rAF scheduler.
 *
 * The returned `schedule` stores the latest callback and arranges exactly one
 * `requestAnimationFrame` flush per frame. Repeated calls within a single frame
 * (e.g. fast key-repeat fanning out several focus commits) replace the pending
 * callback instead of queuing extra paints, so one keypress produces one style
 * commit.
 */
export function useRafCallback(): (callback: () => void) => void {
  const frameRef = useRef(0)
  const callbackRef = useRef<(() => void) | null>(null)

  useEffect(() => {
    return () => {
      if (frameRef.current) cancelAnimationFrame(frameRef.current)
    }
  }, [])

  return useCallback((callback: () => void) => {
    callbackRef.current = callback
    if (frameRef.current) return
    frameRef.current = requestAnimationFrame(() => {
      frameRef.current = 0
      const run = callbackRef.current
      callbackRef.current = null
      run?.()
    })
  }, [])
}
