import { useSyncExternalStore } from "react"
import { fetchAppSettings, saveAppSettings } from "./api"
import { allSettings, hydrateSettings, subscribeSettings } from "./settings"

/**
 * Settings sync transport.
 *
 * SwormHarbor is self-hosted, so the backend is the sync point: on boot we hydrate the
 * local (last-known-good) cache from `GET /api/v1/settings`, and every local
 * change is debounced into a `PUT`. Multiple devices pointed at the same server
 * therefore share themes and preferences. A failed sync never blocks the UI —
 * the local cache keeps working and the next change retries.
 */

export interface SyncStatus {
  state: "idle" | "syncing" | "synced" | "error"
  lastSyncedAt: number | null
}

const DEBOUNCE_MS = 800

let status: SyncStatus = { state: "idle", lastSyncedAt: null }
const statusListeners = new Set<() => void>()

function setStatus(next: Partial<SyncStatus>): void {
  status = { ...status, ...next }
  for (const listener of statusListeners) listener()
}

export function getSyncStatus(): SyncStatus {
  return status
}

export function subscribeSyncStatus(listener: () => void): () => void {
  statusListeners.add(listener)
  return () => {
    statusListeners.delete(listener)
  }
}

export function useSyncStatus(): SyncStatus {
  return useSyncExternalStore(subscribeSyncStatus, getSyncStatus, getSyncStatus)
}

let initialized = false
// Set while applying server values so hydration does not echo straight back.
let applyingRemote = false
let timer: ReturnType<typeof setTimeout> | null = null

async function pushNow(): Promise<void> {
  timer = null
  setStatus({ state: "syncing" })
  try {
    const merged = await saveAppSettings(allSettings())
    applyingRemote = true
    hydrateSettings(merged)
    applyingRemote = false
    setStatus({ state: "synced", lastSyncedAt: Date.now() })
  } catch {
    setStatus({ state: "error" })
  }
}

function schedulePush(): void {
  if (applyingRemote) return
  if (timer != null) clearTimeout(timer)
  timer = setTimeout(() => {
    void pushNow()
  }, DEBOUNCE_MS)
}

/** Hydrate from the server and start pushing local changes. Idempotent. */
export async function initSettingsSync(): Promise<void> {
  if (initialized) return
  initialized = true

  // Subscribe first so a change made during the initial fetch is not lost.
  subscribeSettings(schedulePush)

  try {
    const remote = await fetchAppSettings()
    applyingRemote = true
    hydrateSettings(remote)
    applyingRemote = false
    setStatus({ state: "synced", lastSyncedAt: Date.now() })
  } catch {
    setStatus({ state: "error" })
  }
}
