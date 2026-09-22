import { useEffect, useState } from "react"

/**
 * Returns a copy of `value` that only updates once `delay` ms have elapsed
 * without a further change. Used to keep the Hero backdrop from swapping while
 * the D-pad is still scrolling.
 */
export function useDebouncedValue<T>(value: T, delay: number): T {
  const [debounced, setDebounced] = useState(value)

  useEffect(() => {
    const id = window.setTimeout(() => setDebounced(value), delay)
    return () => window.clearTimeout(id)
  }, [value, delay])

  return debounced
}
