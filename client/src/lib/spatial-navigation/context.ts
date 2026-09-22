import { createContext, useContext } from "react"
import type { Direction } from "./types"

/** Imperative API exposed by `<SpatialNavigationProvider>`. */
export interface SpatialNavigationApi {
  /** Move focus to the nearest focusable node in `direction`. Returns whether focus moved. */
  focusDirection: (direction: Direction) => boolean
  /** Focus the node registered with the given `focusKey`. Returns whether it was found. */
  focusKey: (key: string) => boolean
  /** The `focusKey` of the currently focused node, or `null`. */
  getFocusedKey: () => string | null
  /** Restore focus to the last focused node (or the first focusable). */
  restoreFocus: () => boolean
}

export const SpatialNavigationContext = createContext<SpatialNavigationApi | null>(null)

export function useSpatialNavigation(): SpatialNavigationApi {
  const context = useContext(SpatialNavigationContext)
  if (!context) {
    throw new Error("useSpatialNavigation must be used within a <SpatialNavigationProvider>")
  }
  return context
}
