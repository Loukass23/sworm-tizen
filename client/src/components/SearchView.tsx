import { useCallback, useEffect, useRef, useState } from "react"
import { getCurrentFocusKey, setFocus, useBackKey, useFocusable, useScopeLayout } from "@/lib/navigation"
import { fetchCatalogSearch, type CatalogItem } from "@/lib/api"
import { catalogFocusKey } from "@/lib/keys"
import { FocusableCard } from "./FocusableCard"
import { MediaCardMenu, type CardMenuAction } from "./MediaCardMenu"
import { RoomNav } from "./shell/RoomNav"
import { ROOM_NAV_KEYS, roomNavKey, type RoomId } from "@/lib/rooms"

interface SearchViewProps {
  onOpen: (item: CatalogItem) => void
  /** Builds the long-press action menu for a result card; omit to disable it. */
  cardActions?: (item: CatalogItem) => CardMenuAction[]
  onNavigate: (room: RoomId) => void
}

type KeyKind = "char" | "space" | "delete" | "clear" | "submit"

interface KeyDef {
  id: string
  label: string
  kind: KeyKind
  char?: string
}

/** On-screen keyboard: 10 columns, 5 rows, then four action keys. */
const KEY_ROWS: KeyDef[][] = [
  "ABCDEFGHIJ".split("").map((c) => ({ id: `key-${c}`, label: c, kind: "char", char: c })),
  "KLMNOPQRST".split("").map((c) => ({ id: `key-${c}`, label: c, kind: "char", char: c })),
  "UVWXYZ0123".split("").map((c) => ({ id: `key-${c}`, label: c, kind: "char", char: c })),
  "456789".split("").map((c) => ({ id: `key-${c}`, label: c, kind: "char", char: c })),
  [
    { id: "key-space", label: "Space", kind: "space", char: " " },
    { id: "key-delete", label: "Delete", kind: "delete" },
    { id: "key-clear", label: "Clear", kind: "clear" },
    { id: "key-submit", label: "Search", kind: "submit" },
  ],
]

const RESULT_COLS = 6

/**
 * TV search screen.
 *
 * The keyboard, the query field and the results are a single index grid, so the
 * D-pad moves naturally from a letter row down into the results and back. No
 * text input is used at runtime (an IME would be needed on-device); instead each
 * key appends to the query.
 */
export function SearchView({ onOpen, cardActions, onNavigate }: SearchViewProps) {
  const [query, setQuery] = useState("")
  const [results, setResults] = useState<CatalogItem[]>([])
  const [searching, setSearching] = useState(false)
  const [searched, setSearched] = useState(false)

  const [menuItem, setMenuItem] = useState<CatalogItem | null>(null)
  const menuFocusRef = useRef<string | null>(null)
  const openMenu = useCallback((item: CatalogItem) => {
    menuFocusRef.current = catalogFocusKey(item)
    setMenuItem(item)
  }, [])
  const closeMenu = useCallback(() => {
    const key = menuFocusRef.current
    setMenuItem(null)
    if (key) void setFocus(key)
  }, [])

  const runSearch = useCallback(async (term: string) => {
    const value = term.trim()
    if (!value) return
    setSearching(true)
    setSearched(true)
    try {
      const items = await fetchCatalogSearch(value)
      setResults(items)
      if (items.length > 0) void setFocus(catalogFocusKey(items[0]))
    } catch {
      setResults([])
    } finally {
      setSearching(false)
    }
  }, [])

  const handleKey = useCallback(
    (key: KeyDef) => {
      switch (key.kind) {
        case "char":
        case "space":
          setQuery((value) => (value + (key.char ?? "")).slice(0, 60))
          break
        case "delete":
          setQuery((value) => value.slice(0, -1))
          break
        case "clear":
          setQuery("")
          setResults([])
          setSearched(false)
          void setFocus("key-A")
          break
        case "submit":
          void runSearch(query)
          break
      }
    },
    [query, runSearch],
  )

  // Result rows (wrapped) appended to the keyboard rows in the same grid.
  const resultRows: CatalogItem[][] = []
  for (let i = 0; i < results.length; i += RESULT_COLS) {
    resultRows.push(results.slice(i, i + RESULT_COLS))
  }

  const rows = [
    ROOM_NAV_KEYS,
    ...KEY_ROWS.map((row) => row.map((key) => key.id)),
    ...resultRows.map((row) => row.map((item) => catalogFocusKey(item))),
  ]
  useScopeLayout("root", { mode: "grid", rows })

  useEffect(() => {
    void setFocus("key-A")
  }, [])

  useBackKey(() => {
    const navKey = roomNavKey("search")
    if (getCurrentFocusKey() !== navKey) {
      void setFocus(navKey)
      return
    }
    onNavigate("home")
  })

  const empty = searched && !searching && results.length === 0

  return (
    <div className="search">
      <RoomNav active="search" onNavigate={onNavigate} />
      <header className="search__header">
        <h1 className="search__heading">Search</h1>
        <div className="search__field" aria-label={`Query: ${query || "empty"}`}>
          <span className="search__query">{query || "Type a title…"}</span>
          <span className="search__caret" aria-hidden="true" />
        </div>
      </header>

      <div className="search__body" data-room-scroll>
        <div className="keyboard" aria-label="On-screen keyboard">
          {KEY_ROWS.map((row, rowIndex) => (
            <div className="keyboard__row" key={rowIndex}>
              {row.map((key) => (
                <KeyButton key={key.id} def={key} onPress={handleKey} />
              ))}
            </div>
          ))}
        </div>

        <div className="search__results">
          {searching && <p className="search__status">Searching…</p>}
          {empty && <p className="search__status">No results for “{query.trim()}”.</p>}
          {!searching && results.length > 0 && (
            <p className="search__status">
              {results.length} {results.length === 1 ? "result" : "results"}
            </p>
          )}
          {!searching &&
            resultRows.map((row, rowIndex) => (
              <div className="search__grid" key={rowIndex}>
                {row.map((item, colIndex) => (
                  <FocusableCard
                    key={item.imdb_id}
                    item={item}
                    index={colIndex}
                    isFirst={colIndex === 0}
                    isLast={colIndex === row.length - 1}
                    onFocusItem={() => undefined}
                    onSelect={onOpen}
                    onLongPress={cardActions ? openMenu : undefined}
                  />
                ))}
              </div>
            ))}
        </div>
      </div>

      {menuItem && cardActions && (
        <MediaCardMenu
          title={menuItem.name}
          subtitle={menuItem.media_type === "series" ? "Series" : "Movie"}
          posterUrl={menuItem.poster_url}
          actions={cardActions(menuItem)}
          onClose={closeMenu}
        />
      )}
    </div>
  )
}

function KeyButton({ def, onPress }: { def: KeyDef; onPress: (key: KeyDef) => void }) {
  const { ref, focused } = useFocusable<KeyDef, HTMLButtonElement>({
    focusKey: def.id,
    extraProps: def,
    onEnterPress: (key) => onPress(key),
    accessibilityLabel: def.label,
  })

  return (
    <button
      ref={ref}
      type="button"
      data-focused={focused}
      className={`kb-key tv-focusable${def.kind === "submit" ? " kb-key--accent" : ""}`}
      aria-label={def.label}
      onClick={() => onPress(def)}
    >
      {def.label}
    </button>
  )
}
