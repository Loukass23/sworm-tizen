import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useSyncExternalStore,
} from "react"

/**
 * Index-based spatial navigation.
 *
 * Replaces `norigin-spatial-navigation`: focus routing is derived from an
 * explicit scope layout (grid / row / column) rather than DOM measurement, so a
 * D-pad move never triggers a layout pass. The only measurement-free spatial
 * ordering is by document order, computed lazily for 1-D scopes.
 *
 * Hot path (the home shelves) is a `grid` whose rows are supplied by the screen
 * as arrays of focus keys — movement is pure index arithmetic, which also lets
 * the router fall back to the nearest *mounted* card when a windowed target is
 * not in the DOM.
 */

export type Direction = "left" | "right" | "up" | "down"
export type FocusDetails = { focusKey: string } | null

export type ScopeLayout =
  | { mode: "row" }
  | { mode: "column" }
  | { mode: "auto" }
  | { mode: "grid"; rows: string[][] }

export interface FocusableOptions<Props = unknown> {
  focusKey: string
  onEnterPress?: (props: Props) => void
  /**
   * When set, a held Enter ("OK") opens a context action for this node instead
   * of pressing Enter. Opt in per node: nodes without it keep the immediate
   * keydown dispatch, so buttons stay snappy.
   */
  onLongPress?: (props: Props) => void
  /** Hold duration before `onLongPress` fires (default 550ms). */
  longPressMs?: number
  onFocus?: (layout: FocusDetails, props: Props) => void
  onArrowPress?: (direction: Direction, props: Props) => boolean
  extraProps?: Props
  focusable?: boolean
  accessibilityLabel?: string
  /** Accepted for API compatibility with the previous engine; no-op here. */
  trackChildren?: boolean
  /** Accepted for API compatibility with the previous engine; no-op here. */
  saveLastFocusedChild?: boolean
  /**
   * Trap the D-pad inside this scope while mounted (an open overlay), so focus
   * can never escape to the screen underneath.
   */
  isFocusBoundary?: boolean
}

/**
 * The scope id supplied to every descendant `useFocusable`. Mirrors the old
 * `FocusContext.Provider value={scopeKey}` usage so overlays keep their traps.
 */
export const FocusContext = createContext<string>("root")

interface FocusNode {
  key: string
  el: HTMLElement
  scope: string
  getOptions: () => FocusableOptions<unknown>
}

const nodes = new Map<string, FocusNode>()
const scopeLayouts = new Map<string, { layout: ScopeLayout; signature: string }>()
const listeners = new Set<() => void>()

/**
 * Scopes that trap the D-pad for as long as they are mounted (an open overlay).
 * While any boundary is registered, movement that would leave its scope is
 * refused, so the OSD (still registered underneath) can never steal the ring.
 * A stack: the most recently mounted boundary wins, mirroring the back stack.
 */
const focusBoundaries: Array<{ scope: string; onEmpty?: string }> = []

/** The scope whose trap is currently in force, if any. */
function activeBoundary(): { scope: string; onEmpty?: string } | null {
  for (let i = focusBoundaries.length - 1; i >= 0; i -= 1) {
    const boundary = focusBoundaries[i]
    // A boundary whose nodes have all unmounted is stale — skip it.
    if (nodesInScope(boundary.scope).length > 0) return boundary
  }
  return null
}

/** Register/unregister a trap scope; returns the disposer. */
export function pushFocusBoundary(scope: string, onEmpty?: string): () => void {
  const entry = { scope, onEmpty }
  focusBoundaries.push(entry)
  // Land the ring inside the boundary as soon as it has anything focusable.
  const land = () => {
    if (activeBoundary() !== entry) return
    const inScope = nodesInScope(scope)
    if (inScope.length === 0) return
    if (activeKey && inScope.some((node) => node.key === activeKey)) return
    activate(inScope[0].key)
  }
  land()
  // Nodes register after this runs (children mount after their parent's ref), so
  // also try on the next frame — cheap, one-shot, no polling.
  if (typeof requestAnimationFrame === "function") requestAnimationFrame(land)

  return () => {
    const index = focusBoundaries.lastIndexOf(entry)
    if (index >= 0) focusBoundaries.splice(index, 1)
  }
}

let activeKey: string | null = null
let pendingKey: string | null = null
let inputLocked = false

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function emit(): void {
  for (const listener of listeners) listener()
}

function register(node: FocusNode): void {
  nodes.set(node.key, node)
  if (pendingKey === node.key) {
    pendingKey = null
    activate(node.key)
  }
}

function unregister(key: string): void {
  nodes.delete(key)
  if (activeKey === key) {
    activeKey = null
    // Re-home the ring: into a still-open trap if one exists, else the first
    // focusable node. Without this a closing panel can strand focus on nothing.
    const boundary = activeBoundary()
    if (boundary) {
      const inScope = nodesInScope(boundary.scope)
      if (inScope.length > 0) {
        activate(inScope[0].key)
        return
      }
    }
    const next = firstFocusable()
    if (next && next !== key) activate(next)
    else emit()
  }
}

function activate(key: string): void {
  if (activeKey === key) return
  const node = nodes.get(key)
  if (!node) {
    pendingKey = key
    return
  }
  activeKey = key
  emit()
  const options = node.getOptions()
  options.onFocus?.(null, options.extraProps as never)
}

/** Move focus to a registered key, or queue it until that node mounts. */
export function setFocus(key: string): void {
  if (nodes.has(key)) activate(key)
  else pendingKey = key
}

export function getCurrentFocusKey(): string | null {
  return activeKey
}

function domOrder(a: HTMLElement, b: HTMLElement): number {
  if (a === b) return 0
  const position = a.compareDocumentPosition(b)
  if (position & Node.DOCUMENT_POSITION_FOLLOWING) return -1
  if (position & Node.DOCUMENT_POSITION_PRECEDING) return 1
  return 0
}

function nodesInScope(scope: string): FocusNode[] {
  const list: FocusNode[] = []
  for (const node of nodes.values()) {
    if (node.scope === scope) list.push(node)
  }
  return list.sort((a, b) => domOrder(a.el, b.el))
}

function firstRegistered(rows: string[][]): string | null {
  for (const row of rows) {
    for (const key of row) {
      if (nodes.has(key)) return key
    }
  }
  return null
}

/**
 * Grid routing with a mounted-node fallback: if the ideal target is windowed
 * out of the DOM, snap to the nearest mounted card in that row instead of
 * pinning focus on an unmounted key.
 */
function resolveGrid(rows: string[][], from: string, direction: Direction): string | null {
  if (rows.length === 0) return null

  let row = -1
  let col = -1
  for (let r = 0; r < rows.length; r += 1) {
    const c = rows[r].indexOf(from)
    if (c >= 0) {
      row = r
      col = c
      break
    }
  }
  if (row < 0) return firstRegistered(rows)

  const nearestMounted = (candidates: string[], target: number): string | null => {
    let best: string | null = null
    let bestDistance = Infinity
    for (let i = 0; i < candidates.length; i += 1) {
      if (!nodes.has(candidates[i])) continue
      const distance = Math.abs(i - target)
      if (distance < bestDistance) {
        bestDistance = distance
        best = candidates[i]
      }
    }
    return best
  }

  switch (direction) {
    case "left": {
      if (col <= 0) return null
      const candidate = rows[row][col - 1]
      return nodes.has(candidate) ? candidate : null
    }
    case "right": {
      if (col >= rows[row].length - 1) return null
      const candidate = rows[row][col + 1]
      return nodes.has(candidate) ? candidate : null
    }
    case "up": {
      if (row <= 0) return null
      const target = rows[row - 1]
      return nearestMounted(target, Math.min(col, target.length - 1))
    }
    case "down": {
      if (row >= rows.length - 1) return null
      const target = rows[row + 1]
      return nearestMounted(target, Math.min(col, target.length - 1))
    }
    default:
      return null
  }
}

function resolveOrdered(from: string, direction: Direction, layout: ScopeLayout): string | null {
  const scope = nodes.get(from)?.scope ?? "root"
  const ordered = nodesInScope(scope)
  if (ordered.length === 0) return null

  const index = ordered.findIndex((node) => node.key === from)
  if (index < 0) return ordered[0].key

  if (layout.mode === "row" && direction !== "left" && direction !== "right") return null
  if (layout.mode === "column" && direction !== "up" && direction !== "down") return null

  const forward = direction === "right" || direction === "down"
  const backward = direction === "left" || direction === "up"
  if (forward) return ordered[index + 1]?.key ?? null
  if (backward) return ordered[index - 1]?.key ?? null
  return null
}

function resolveNext(from: string, direction: Direction): string | null {
  const scope = nodes.get(from)?.scope ?? "root"
  const layout = scopeLayouts.get(scope)?.layout ?? { mode: "auto" as const }
  if (layout.mode === "grid") return resolveGrid(layout.rows, from, direction)
  return resolveOrdered(from, direction, layout)
}

function firstFocusable(): string | null {
  const root = nodesInScope("root")
  if (root.length > 0) return root[0].key
  for (const node of nodes.values()) return node.key
  return null
}

function moveFocus(direction: Direction): void {
  if (inputLocked) return
  // A D-pad move while Enter is held cancels the pending long press.
  clearPress()

  if (!activeKey) {
    const first = firstFocusable()
    if (first) activate(first)
    return
  }

  const node = nodes.get(activeKey)
  if (!node) {
    activeKey = null
    return
  }

  const options = node.getOptions()
  if (options.onArrowPress?.(direction, options.extraProps as never) === false) return

  const next = resolveNext(activeKey, direction)

  // While a trap scope is open, refuse any move that would leave it. `next` may
  // legitimately be null at the edge of the trap, which simply holds the ring.
  const boundary = activeBoundary()
  if (boundary) {
    const target = next ? nodes.get(next) : undefined
    if (!target || target.scope !== boundary.scope) {
      // Re-home onto the trap's first node if focus somehow sat outside it.
      const inScope = nodesInScope(boundary.scope)
      if (inScope.length > 0 && !inScope.some((n) => n.key === activeKey)) {
        activate(inScope[0].key)
      }
      return
    }
  }

  if (next && next !== activeKey) {
    inputLocked = true
    requestAnimationFrame(() => {
      inputLocked = false
    })
    activate(next)
  }
}

const KEY_DIRECTIONS: Record<string, Direction> = {
  ArrowLeft: "left",
  ArrowRight: "right",
  ArrowUp: "up",
  ArrowDown: "down",
}

const KEY_CODE_DIRECTIONS: Record<number, Direction> = {
  37: "left",
  38: "up",
  39: "right",
  40: "down",
}

/**
 * Long-press bookkeeping. Enter keydown on a node that opted into `onLongPress`
 * starts a timer; the node's normal select fires on keyup only if the hold was
 * short. A fire while held consumes the press so keyup does not also select.
 */
const DEFAULT_LONG_PRESS_MS = 550
let pressTimer: number | null = null
let pressKey: string | null = null
let longPressFired = false

function clearPress(): void {
  if (pressTimer != null) {
    window.clearTimeout(pressTimer)
    pressTimer = null
  }
  pressKey = null
  longPressFired = false
}

function isEnter(event: KeyboardEvent): boolean {
  return event.key === "Enter" || event.keyCode === 13
}

function handleKeyDown(event: KeyboardEvent): void {
  const direction = KEY_DIRECTIONS[event.key] ?? KEY_CODE_DIRECTIONS[event.keyCode]
  if (direction) {
    event.preventDefault()
    moveFocus(direction)
    return
  }
  if (!isEnter(event)) return

  const node = activeKey ? nodes.get(activeKey) : null
  if (!node) return
  const options = node.getOptions()
  event.preventDefault()

  // No long-press handler: keep the immediate, snappy keydown dispatch.
  if (!options.onLongPress) {
    options.onEnterPress?.(options.extraProps as never)
    return
  }

  // Held key auto-repeat must not restart the timer.
  if (event.repeat || pressKey != null) return

  pressKey = activeKey
  longPressFired = false
  pressTimer = window.setTimeout(() => {
    pressTimer = null
    // Focus moved while Enter was held — cancel instead of opening a stale menu.
    if (pressKey !== activeKey) {
      clearPress()
      return
    }
    longPressFired = true
    const current = pressKey ? nodes.get(pressKey) : null
    if (!current) return
    const currentOptions = current.getOptions()
    currentOptions.onLongPress?.(currentOptions.extraProps as never)
  }, options.longPressMs ?? DEFAULT_LONG_PRESS_MS)
}

function handleKeyUp(event: KeyboardEvent): void {
  if (!isEnter(event) || pressKey == null) return
  const key = pressKey
  const fired = longPressFired
  clearPress()
  // A long press already opened its menu; the release must not also select.
  if (fired) return
  const node = nodes.get(key)
  if (!node) return
  const options = node.getOptions()
  options.onEnterPress?.(options.extraProps as never)
}

interface NavGlobal extends Window {
  __swormharborNavBound?: boolean
}

if (typeof window !== "undefined") {
  const target = window as NavGlobal
  if (!target.__swormharborNavBound) {
    target.__swormharborNavBound = true
    window.addEventListener("keydown", handleKeyDown)
    window.addEventListener("keyup", handleKeyUp)
  }
}

/**
 * Declare the navigation layout for a scope. Screens own exactly one scope, so
 * the registration is mounted/unmounted with them (no global re-measure pass).
 */
export function useScopeLayout(scope: string, layout: ScopeLayout): void {
  const signature = JSON.stringify(layout)
  const layoutRef = useRef(layout)

  useEffect(() => {
    layoutRef.current = layout
  })

  useEffect(() => {
    scopeLayouts.set(scope, { layout: layoutRef.current, signature })
    return () => {
      const current = scopeLayouts.get(scope)
      if (current && current.signature === signature) scopeLayouts.delete(scope)
    }
  }, [scope, signature])
}

/**
 * Register a focusable element. Returns `{ ref, focused }`; `focused` flips via
 * an external-store subscription so only the two affected nodes re-render on a
 * move (memoized cards are not reconciled).
 */
export function useFocusable<Props = unknown, El extends HTMLElement = HTMLElement>(
  options: FocusableOptions<Props>,
): { ref: (el: El | null) => void; focused: boolean } {
  const { focusKey, focusable = true, isFocusBoundary = false } = options
  const scope = useContext(FocusContext)
  const optionsRef = useRef(options)

  useEffect(() => {
    optionsRef.current = options
  })

  // A boundary node traps the D-pad inside its scope while it is mounted. The
  // node itself is usually non-focusable (a panel container), so this is driven
  // by the scope, not by the node's own registration.
  useEffect(() => {
    if (!isFocusBoundary) return
    return pushFocusBoundary(scope)
  }, [isFocusBoundary, scope])

  const ref = useCallback(
    (el: El | null) => {
      if (!focusable) return
      if (el) {
        register({
          key: focusKey,
          el,
          scope,
          getOptions: () => optionsRef.current as unknown as FocusableOptions<unknown>,
        })
      } else {
        unregister(focusKey)
      }
    },
    [focusKey, focusable, scope],
  )

  const getSnapshot = useCallback(() => activeKey === focusKey, [focusKey])
  const focused = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)

  return { ref, focused }
}

const BACK_KEYS = new Set(["Escape", "GoBack"])
const BACK_KEY_CODES = new Set([8, 27, 461, 10009])

interface TizenHwKeyEvent extends Event {
  keyName?: string
}

/** Mounted back-key handlers, in mount order; the last one is innermost. */
const backHandlers: Array<{ current: () => void }> = []

/** Run only the innermost mounted back handler. */
function dispatchBack(): void {
  const handler = backHandlers[backHandlers.length - 1]
  handler?.current()
}

interface BackGlobal extends Window {
  __swormharborBackBound?: boolean
}

if (typeof window !== "undefined") {
  const target = window as BackGlobal
  if (!target.__swormharborBackBound) {
    target.__swormharborBackBound = true
    const onKeyDown = (event: KeyboardEvent) => {
      if (BACK_KEYS.has(event.key) || BACK_KEY_CODES.has(event.keyCode)) {
        event.preventDefault()
        event.stopPropagation()
        dispatchBack()
      }
    }
    const onHwKey = (event: Event) => {
      if ((event as TizenHwKeyEvent).keyName === "back") {
        event.preventDefault()
        dispatchBack()
      }
    }
    window.addEventListener("keydown", onKeyDown)
    window.addEventListener("tizenhwkey", onHwKey as EventListener)
  }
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
    // A stack, so the most-recently-mounted handler (the innermost overlay)
    // wins. A single global listener would fire every handler at once — a
    // player nested under a room would run both back actions, so closing a
    // panel (e.g. the stream picker) would also exit playback.
    backHandlers.push(handlerRef)
    return () => {
      const index = backHandlers.lastIndexOf(handlerRef)
      if (index >= 0) backHandlers.splice(index, 1)
    }
  }, [])
}

const INFO_KEYS = new Set(["Info"])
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

/**
 * Hardware media-transport and colour-key actions. Names mirror Harbor's hotkey
 * actions (Stream switcher, Stats/Info, Fullscreen, tracks), adapted to the
 * Tizen remote's dedicated keys.
 */
export type MediaAction =
  | "playPause"
  | "stop"
  | "rewind"
  | "fastForward"
  | "red"
  | "green"
  | "yellow"
  | "blue"

/** Tizen media/colour keyCodes → action. Matched before the DOM key name. */
export const MEDIA_KEY_CODES: Record<number, MediaAction> = {
  415: "playPause", // MediaPlayPause
  19: "playPause", // Pause (some panels)
  413: "stop", // Stop
  412: "rewind", // Rewind
  417: "fastForward", // Fast-forward
  403: "red", // ColorF0Red
  404: "green", // ColorF1Green
  405: "yellow", // ColorF2Yellow
  406: "blue", // ColorF3Blue
}

/** DOM `event.key` fallbacks for panels that report names instead of keyCodes. */
export const MEDIA_KEY_NAMES: Record<string, MediaAction> = {
  MediaPlayPause: "playPause",
  MediaPlay: "playPause",
  MediaPause: "playPause",
  Pause: "playPause",
  Stop: "stop",
  MediaStop: "stop",
  MediaRewind: "rewind",
  Rewind: "rewind",
  MediaFastForward: "fastForward",
  FastForward: "fastForward",
  ColorF0Red: "red",
  ColorF1Green: "green",
  ColorF2Yellow: "yellow",
  ColorF3Blue: "blue",
}

/** Resolve an incoming keydown to a media action, or null. */
export function mediaActionFor(keyCode: number, key: string): MediaAction | null {
  return MEDIA_KEY_CODES[keyCode] ?? MEDIA_KEY_NAMES[key] ?? null
}

export type MediaKeyHandlers = Partial<Record<MediaAction, () => void>>

/**
 * Registers global handlers for the hardware media-transport and colour keys.
 * Missing handlers are ignored, so a screen only binds the keys it supports.
 */
export function useMediaKeys(handlers: MediaKeyHandlers): void {
  const handlersRef = useRef(handlers)

  useEffect(() => {
    handlersRef.current = handlers
  }, [handlers])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const action = mediaActionFor(event.keyCode, event.key)
      if (!action) return
      const handler = handlersRef.current[action]
      if (!handler) return
      event.preventDefault()
      event.stopPropagation()
      handler()
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [])
}
