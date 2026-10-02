import { useSyncExternalStore } from "react"
import { apiWebSocketUrl, createRemoteRoom } from "./api"

/**
 * Companion-remote host (the TV side).
 *
 * On boot the TV opens a pairing room (`POST /api/v1/remote/room`) and connects
 * a host WebSocket to the relay. The phone joins the same room and sends
 * commands; the TV publishes playback snapshots so the phone can show
 * now-playing and progress. The wire protocol mirrors Harbor's
 * (`src/lib/remote/protocol.ts`).
 */

export const REMOTE_PROTO = 1

export type RemoteNavKey = "up" | "down" | "left" | "right" | "select" | "back"

export type RemoteCommand =
  | { action: "play" }
  | { action: "pause" }
  | { action: "toggle" }
  | { action: "seek"; positionSec: number }
  | { action: "nav"; key: RemoteNavKey }
  | { action: "openSearch" }
  | { action: "openSettings" }
  | { action: "openLibrary" }
  | { action: "playTitle"; imdbId: string; mediaType?: "movie" | "series"; title?: string }
  | { action: "ping" }

export interface RemoteSnapshot {
  proto: number
  idle: boolean
  mediaTitle: string | null
  positionSec: number
  durationSec: number
  playing: boolean
  updatedAt: number
}

export type RemoteStatus = "idle" | "connecting" | "connected" | "error"

/** A handler returns true when it has consumed the command. */
export type RemoteCommandHandler = (command: RemoteCommand) => boolean

const RECONNECT_MS = 3000

const NAV_TO_DOM_KEY: Record<RemoteNavKey, string> = {
  up: "ArrowUp",
  down: "ArrowDown",
  left: "ArrowLeft",
  right: "ArrowRight",
  select: "Enter",
  back: "Escape",
}

let socket: WebSocket | null = null
let code: string | null = null
let status: RemoteStatus = "idle"
let started = false
let reconnectTimer: ReturnType<typeof setTimeout> | null = null
// Latest snapshot pushed by the app; re-sent on (re)connect so the server cache
// and any joining phone always see current state.
let lastSnapshot: RemoteSnapshot | null = null

const statusListeners = new Set<() => void>()
const commandHandlers = new Set<RemoteCommandHandler>()

function setStatus(next: RemoteStatus): void {
  if (status === next) return
  status = next
  for (const listener of statusListeners) listener()
}

export function idleSnapshot(): RemoteSnapshot {
  return {
    proto: REMOTE_PROTO,
    idle: true,
    mediaTitle: null,
    positionSec: 0,
    durationSec: 0,
    playing: false,
    updatedAt: Date.now(),
  }
}

export function getRemoteCode(): string | null {
  return code
}

export function getRemoteStatus(): RemoteStatus {
  return status
}

export function subscribeRemoteStatus(listener: () => void): () => void {
  statusListeners.add(listener)
  return () => {
    statusListeners.delete(listener)
  }
}

export function useRemoteStatus(): RemoteStatus {
  return useSyncExternalStore(subscribeRemoteStatus, getRemoteStatus, getRemoteStatus)
}

export function subscribeRemoteCommands(handler: RemoteCommandHandler): () => void {
  commandHandlers.add(handler)
  return () => {
    commandHandlers.delete(handler)
  }
}

function dispatch(command: RemoteCommand): void {
  for (const handler of commandHandlers) {
    if (handler(command)) return
  }
}

/** Parse and dispatch a raw host-socket message. Exposed for tests. */
export function handleRemoteMessage(raw: string): void {
  let message: { t?: string; command?: RemoteCommand }
  try {
    message = JSON.parse(raw) as typeof message
  } catch {
    return
  }
  if (message.t === "cmd" && message.command) dispatch(message.command)
}

/** Push the current playback state to every connected phone. */
export function publishSnapshot(snapshot: RemoteSnapshot): void {
  lastSnapshot = snapshot
  if (typeof WebSocket === "undefined" || socket?.readyState !== WebSocket.OPEN) return
  socket.send(JSON.stringify({ t: "snapshot", snapshot }))
}

/** Turn a phone navigation command into the keyboard event the nav layer reads. */
export function dispatchNavKey(key: RemoteNavKey): void {
  if (typeof window === "undefined") return
  const domKey = NAV_TO_DOM_KEY[key]
  window.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: domKey,
      bubbles: true,
      cancelable: true,
    }),
  )
  // Cards dispatch their select on keyup (so a long press can open a menu);
  // without a matching keyup a phone "select" on a card would do nothing.
  if (key === "select") {
    window.dispatchEvent(
      new KeyboardEvent("keyup", {
        key: domKey,
        bubbles: true,
        cancelable: true,
      }),
    )
  }
}

function scheduleReconnect(): void {
  if (!started || reconnectTimer != null) return
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null
    connect()
  }, RECONNECT_MS)
}

function connect(): void {
  if (!code || typeof WebSocket === "undefined") return
  setStatus("connecting")
  const url = apiWebSocketUrl(`/api/remote?role=host&code=${encodeURIComponent(code)}`)
  socket = new WebSocket(url)
  socket.onopen = () => {
    setStatus("connected")
    // Re-publish current state so the server caches it for phones that join
    // later (and so it survives host reconnects / backend restarts).
    if (lastSnapshot) socket?.send(JSON.stringify({ t: "snapshot", snapshot: lastSnapshot }))
  }
  socket.onmessage = (event) => handleRemoteMessage(String(event.data))
  socket.onclose = () => {
    setStatus("error")
    scheduleReconnect()
  }
  socket.onerror = () => setStatus("error")
}

/** Open the TV's pairing room and connect the host socket. Idempotent. */
export async function initRemoteHost(): Promise<void> {
  if (started || typeof WebSocket === "undefined") return
  started = true
  setStatus("connecting")
  try {
    code = await createRemoteRoom()
    connect()
  } catch {
    setStatus("error")
    started = false
  }
}

/** Force reconnect / get a new code for the companion remote host. */
export async function refreshRemoteHost(): Promise<void> {
  if (reconnectTimer != null) {
    clearTimeout(reconnectTimer)
    reconnectTimer = null
  }
  if (socket) {
    socket.close()
    socket = null
  }
  started = false
  code = null
  await initRemoteHost()
}

