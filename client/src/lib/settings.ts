import { useSyncExternalStore } from "react"

/**
 * Client settings store.
 *
 * Persists a flat `key → string` map. Phase A keeps it in `localStorage` as the
 * last-known-good cache; Phase B layers the SwormHarbor backend (`GET/PUT
 * /api/v1/settings`) on top so themes and preferences follow every device that
 * points at the same server. This module owns the client cache + reactivity;
 * the transport is added in `syncSettings` (Phase B).
 */

const STORAGE_KEY = "swormharbor.settings.v1"

type Settings = Record<string, string>

let cache: Settings | null = null
const listeners = new Set<() => void>()

function readLocal(): Settings {
  if (typeof localStorage === "undefined") return {}
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== "object") return {}
    const out: Settings = {}
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === "string") out[key] = value
    }
    return out
  } catch {
    return {}
  }
}

function store(): Settings {
  if (cache == null) cache = readLocal()
  return cache
}

function persist(): void {
  if (typeof localStorage === "undefined") return
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(store()))
  } catch {
    // Quota / private mode — keep the in-memory value.
  }
}

function emit(): void {
  for (const listener of listeners) listener()
}

export function subscribeSettings(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function getSetting(key: string, fallback = ""): string {
  const value = store()[key]
  return value === undefined ? fallback : value
}

export function setSetting(key: string, value: string): void {
  const current = store()
  if (current[key] === value) return
  current[key] = value
  persist()
  emit()
}

export function allSettings(): Settings {
  return { ...store() }
}

/**
 * Merge authoritative settings (e.g. fetched from the backend) without
 * clobbering keys that are absent from the payload.
 */
export function hydrateSettings(values: Settings): void {
  const current = store()
  let changed = false
  for (const [key, value] of Object.entries(values)) {
    if (current[key] !== value) {
      current[key] = value
      changed = true
    }
  }
  if (changed) {
    persist()
    emit()
  }
}

/** Subscribe a component to a single setting. */
export function useSetting(key: string, fallback = ""): string {
  const subscribe = (onChange: () => void) => subscribeSettings(onChange)
  const getSnapshot = () => getSetting(key, fallback)
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}
