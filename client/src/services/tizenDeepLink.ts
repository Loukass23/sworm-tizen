// Tizen AppControl deep-link ingestion.
//
// Smart Hub preview tiles launch the app with an AppControl whose `data` array
// carries a `PAYLOAD` entry. That entry's value is a JSON string of the form
// `{"action_data":{"streamId":"..."}}`; we extract `streamId` and hand it to
// the app so it can bypass the Big Picture UI and mount the player directly.
//
// Everything is guarded behind `window.tizen` so the module is a no-op in a
// standard desktop browser.

export interface DeepLinkTarget {
  streamId: string
  [key: string]: unknown
}

type DeepLinkHandler = (streamId: string) => void

let handler: DeepLinkHandler | null = null
let pendingStreamId: string | null = null

function parseStreamId(appControl: TizenAppControl | null | undefined): string | null {
  const data = appControl?.data
  if (!Array.isArray(data)) return null

  const payload = data.find((entry) => entry && entry.key === "PAYLOAD")
  const raw = payload?.value?.[0]
  if (typeof raw !== "string") return null

  try {
    const parsed = JSON.parse(raw) as { action_data?: DeepLinkTarget }
    const streamId = parsed?.action_data?.streamId
    return typeof streamId === "string" && streamId.length > 0 ? streamId : null
  } catch {
    return null
  }
}

function deliver(streamId: string): void {
  if (handler) {
    handler(streamId)
  } else {
    pendingStreamId = streamId
  }
}

/**
 * Register a deep-link handler. Returns an unsubscribe function. If a deep link
 * arrived before registration (e.g. at boot), it is delivered immediately.
 */
export function onDeepLink(callback: DeepLinkHandler): () => void {
  handler = callback
  if (pendingStreamId) {
    const id = pendingStreamId
    pendingStreamId = null
    callback(id)
  }
  return () => {
    if (handler === callback) handler = null
  }
}

/** Boot listener for Tizen AppControl deep links. No-op outside Tizen. */
export function initTizenDeepLink(): void {
  if (typeof window === "undefined" || !window.tizen) return

  const app = window.tizen.application?.getCurrentApplication?.()

  if (app?.getRequestedAppControl) {
    try {
      app.getRequestedAppControl(
        (appControl) => {
          const streamId = parseStreamId(appControl)
          if (streamId) deliver(streamId)
        },
        () => undefined,
      )
    } catch {
      // Not a deep-link launch — ignore.
    }
  }

  // Relaunch with an AppControl while the app is already running.
  try {
    const listen = window.addEventListener.bind(window) as (
      type: string,
      listener: EventListener,
    ) => void
    listen("appcontrol", ((event: Event) => {
      const detail = (event as unknown as { detail?: TizenAppControl }).detail
      const streamId = parseStreamId(detail)
      if (streamId) deliver(streamId)
    }) as EventListener)
  } catch {
    // Event not supported on this platform — ignore.
  }
}
