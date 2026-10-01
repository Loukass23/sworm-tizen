import type { CatalogItem } from "./api"

/**
 * Stable navigation focus key for a catalog card.
 *
 * `rowId` scopes the key to the rail the card is rendered in. A title can appear
 * in several rails at once (e.g. "Backrooms" in both Popular Movies and New
 * Movies). Without a row scope those occurrences share one key, the focus store
 * treats them as a single node, and every copy lights up when one is focused.
 * An empty `rowId` keeps the bare `card-<id>` form (Continue Watching, search
 * results — rows guaranteed not to repeat an id).
 */
export function catalogFocusKey(item: CatalogItem, rowId = ""): string {
  return rowId ? `card-${rowId}:${item.imdb_id}` : `card-${item.imdb_id}`
}
