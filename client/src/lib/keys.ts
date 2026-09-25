import type { CatalogItem } from "./api"

/** Stable navigation focus key for a catalog card. */
export function catalogFocusKey(item: CatalogItem): string {
  return `card-${item.imdb_id}`
}
