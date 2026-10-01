/**
 * Room registry for the TV shell.
 *
 * Mirrors Harbor's "rooms" concept (Home / Movies / Shows / Anime / Library /
 * Addons / Settings) reduced to the rooms SwormHarbor can actually back with its own
 * API. The room bar is rendered as the first row of every room's navigation
 * grid (see `ROOM_NAV_KEYS`), so the D-pad can move from the dock straight down
 * into the content without cross-scope focus handling.
 */

export type RoomId = "home" | "movies" | "shows" | "anime" | "library" | "search" | "settings"

export interface RoomDef {
  id: RoomId
  label: string
  /** Single-path (possibly multi-subpath) 24x24 SVG `d` used by the dock. */
  icon: string
}

export const ROOMS: RoomDef[] = [
  {
    id: "home",
    label: "Home",
    icon: "M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z",
  },
  {
    id: "movies",
    label: "Movies",
    icon: "M3 6h18v3H3zM5 3l2 3M10 3l2 3M15 3l2 3M3 9h18v11a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z",
  },
  {
    id: "shows",
    label: "Shows",
    icon: "M3 7h18v12H3zM8 3l4 4 4-4M9 21v-2M15 21v-2",
  },
  {
    id: "anime",
    label: "Anime",
    icon: "M12 2.5l2.4 6.1 6.1 2.4-6.1 2.4L12 19.5l-2.4-6.1L3.5 11l6.1-2.4z",
  },
  {
    id: "library",
    label: "Library",
    icon: "M4 4h4v16H4zM9.5 4h4v16h-4zM15 5l3.8 1-3.8 14.7-3.8-1z",
  },
  {
    id: "search",
    label: "Search",
    icon: "M10 2a8 8 0 1 0 5.3 14l5.4 5.4 1.4-1.4L16.7 14.6A8 8 0 0 0 10 2zm0 2a6 6 0 1 1 0 12 6 6 0 0 1 0-12z",
  },
  {
    id: "settings",
    label: "Settings",
    icon: "M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zm0 2a2 2 0 1 1 0 4 2 2 0 0 1 0-4zM11 2h2l.4 2.6 2 .8 2.2-1.5 1.4 1.4-1.5 2.2.8 2 2.6.4v2l-2.6.4-.8 2 1.5 2.2-1.4 1.4-2.2-1.5-2 .8L13 22h-2l-.4-2.6-2-.8-2.2 1.5-1.4-1.4 1.5-2.2-.8-2L3 13v-2l2.6-.4.8-2L4.9 4.4 6.3 3l2.2 1.5 2-.8z",
  },
]

/** Stable focus key for a room's dock chip. */
export function roomNavKey(id: RoomId): string {
  return `room-${id}`
}

/** Dock focus keys in display order — prepended as row 0 of every room grid. */
export const ROOM_NAV_KEYS: string[] = ROOMS.map((room) => roomNavKey(room.id))
