import { useCallback, useEffect, useState } from "react"
import { getCurrentFocusKey, setFocus, useBackKey, useFocusable, useScopeLayout } from "@/lib/navigation"
import { applyTheme, DEFAULT_THEME_ID, THEME_PRESETS, type ThemePreset } from "@/lib/themes"
import { setSetting, useSetting } from "@/lib/settings"
import { useSyncStatus, type SyncStatus } from "@/lib/settingsSync"
import { RoomNav } from "./shell/RoomNav"
import { ROOM_NAV_KEYS, roomNavKey, type RoomId } from "@/lib/rooms"
import {
  fetchProviders,
  fetchTrackingStatus,
  remotePageUrl,
  trackingConnect,
  trackingDisconnect,
  trackingPoll,
  triggerScan,
  type ProvidersInfo,
  type TrackingStatus,
} from "@/lib/api"
import { getRemoteCode, useRemoteStatus } from "@/lib/remoteHost"

interface SettingsViewProps {
  onNavigate: (room: RoomId) => void
  /** Notified after a connect/disconnect so the dashboard watchlist refreshes. */
  onTrackingChanged?: () => void
}

const SIMKL_KEY = "settings-simkl"
const SCAN_KEY = "settings-scan"
const THEME_KEY = "theme"

/** Focus keys for the theme picker, in preset order. */
const THEME_FOCUS_KEYS = THEME_PRESETS.map((preset) => `theme-${preset.id}`)

/** Chunk the preset row so the D-pad wraps into a tidy grid. */
function chunkRows(keys: string[], size: number): string[][] {
  const rows: string[][] = []
  for (let i = 0; i < keys.length; i += size) rows.push(keys.slice(i, i + size))
  return rows
}

const THEME_ROWS = chunkRows(THEME_FOCUS_KEYS, 4)

/** Human-readable sync state for the Appearance section. */
function syncLabel(sync: SyncStatus): string {
  switch (sync.state) {
    case "syncing":
      return "Syncing…"
    case "synced":
      return "Synced with your SwormHarbor server."
    case "error":
      return "Saved on this device — server sync is offline."
    default:
      return "Saved on this device."
  }
}

/**
 * Settings room: configured stream sources (read-only), the tracker device-code
 * connection, and a library rescan. SwormHarbor keeps all secrets on the backend, so
 * this screen only ever renders non-sensitive summaries.
 */
export function SettingsView({ onNavigate, onTrackingChanged }: SettingsViewProps) {
  const [providers, setProviders] = useState<ProvidersInfo | null>(null)
  const [status, setStatus] = useState<TrackingStatus | null>(null)
  const [pin, setPin] = useState<string | null>(null)
  const [verificationUrl, setVerificationUrl] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [scanMessage, setScanMessage] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    const [providersResult, statusResult] = await Promise.allSettled([
      fetchProviders(),
      fetchTrackingStatus(),
    ])
    setProviders(providersResult.status === "fulfilled" ? providersResult.value : null)
    setStatus(statusResult.status === "fulfilled" ? statusResult.value : null)
  }, [])

  useEffect(() => {
    let cancelled = false
    void (async () => {
      const [providersResult, statusResult] = await Promise.allSettled([
        fetchProviders(),
        fetchTrackingStatus(),
      ])
      if (cancelled) return
      setProviders(providersResult.status === "fulfilled" ? providersResult.value : null)
      setStatus(statusResult.status === "fulfilled" ? statusResult.value : null)
    })()
    return () => {
      cancelled = true
    }
  }, [])

  const activeTheme = useSetting(THEME_KEY, DEFAULT_THEME_ID)
  const sync = useSyncStatus()
  const remoteStatus = useRemoteStatus()
  // Capture the initial preset so focus lands on the active theme on mount
  // without a later preset change yanking focus back from wherever it is.
  const [initialTheme] = useState(activeTheme)

  useScopeLayout("root", {
    mode: "grid",
    rows: [ROOM_NAV_KEYS, [SIMKL_KEY, SCAN_KEY], ...THEME_ROWS],
  })
  useEffect(() => {
    void setFocus(`theme-${initialTheme}`)
  }, [initialTheme])
  useBackKey(() => {
    const navKey = roomNavKey("settings")
    if (getCurrentFocusKey() !== navKey) {
      void setFocus(navKey)
      return
    }
    onNavigate("home")
  })

  const selectTheme = useCallback((id: string) => {
    setSetting(THEME_KEY, id)
    applyTheme(id)
  }, [])

  const connected = status?.connected === true

  const act = useCallback(async () => {
    setBusy(true)
    setError(null)
    try {
      if (connected) {
        await trackingDisconnect()
        await refresh()
        onTrackingChanged?.()
      } else if (pin) {
        const result = await trackingPoll()
        if (result.connected) {
          setPin(null)
          await refresh()
          onTrackingChanged?.()
        } else {
          setError("Not authorized yet. Enter the code at the link, then check again.")
        }
      } else {
        const result = await trackingConnect()
        setPin(result.user_code)
        setVerificationUrl(result.verification_url)
      }
    } catch {
      setError("Tracking request failed. Try again.")
    } finally {
      setBusy(false)
    }
  }, [connected, pin, refresh, onTrackingChanged])

  const rescan = useCallback(async () => {
    setScanMessage("Scanning…")
    await triggerScan()
    setScanMessage("Rescan requested. New titles appear shortly.")
  }, [])

  const actionLabel = connected ? "Disconnect" : pin ? "Check" : "Connect"

  return (
    <div className="settings">
      <div className="settings__scroll" data-room-scroll>
        <RoomNav active="settings" onNavigate={onNavigate} />

        <header className="settings__header">
          <h1 className="settings__title">Settings</h1>
          <p className="settings__subtitle">Sources, tracking, and library maintenance.</p>
        </header>

        <section className="settings__section" aria-label="Sources">
          <h2 className="settings__section-title">Sources</h2>
          {providers && providers.addons.length > 0 ? (
            <ul className="settings__list">
              {providers.addons.map((addon) => (
                <li key={addon.url} className="settings__row">
                  <span className="settings__row-label">Addon</span>
                  <span className="settings__row-value">{addon.host}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="settings__hint">
              No Stremio addons configured. Set <code>STREMIO_ADDONS</code> on the backend.
            </p>
          )}
          <p className="settings__hint">
            TorBox: {providers?.torbox_configured ? "configured" : "not configured"}
          </p>
        </section>

        <section className="settings__section" aria-label="Tracking">
          <h2 className="settings__section-title">Tracking</h2>
          <p className="settings__status">
            {status?.label ?? "Tracking"}:{" "}
            {status?.configured
              ? connected
                ? `connected${status.user ? ` as ${status.user}` : ""}`
                : "not connected"
              : "not configured"}
          </p>
          {pin && !connected && (
            <div className="settings__pin">
              <span>
                Open{" "}
                <span className="simkl__url">{verificationUrl ?? "simkl.com/apps/pin/"}</span> and
                enter
              </span>
              <span className="settings__code">{pin}</span>
            </div>
          )}
          {error && <p className="settings__error">{error}</p>}
          <div className="settings__actions">
            <ActionButton focusKey={SIMKL_KEY} label={busy ? "…" : actionLabel} onSelect={act} />
            <ActionButton focusKey={SCAN_KEY} label="Rescan library" onSelect={rescan} />
          </div>
          {scanMessage && <p className="settings__hint">{scanMessage}</p>}
        </section>

        <section className="settings__section" aria-label="Appearance">
          <h2 className="settings__section-title">Appearance</h2>
          <p className="settings__hint">
            Harbor's eleven presets. {syncLabel(sync)}
          </p>
          <div className="themes__grid">
            {THEME_PRESETS.map((preset) => (
              <ThemeCard
                key={preset.id}
                preset={preset}
                active={preset.id === activeTheme}
                onSelect={() => selectTheme(preset.id)}
              />
            ))}
          </div>
        </section>

        <section className="settings__section" aria-label="Remote">
          <h2 className="settings__section-title">Phone remote</h2>
          <p className="settings__hint">
            Open the remote on your phone and enter this code for this TV.
          </p>
          {getRemoteCode() ? (
            <p className="settings__code">{getRemoteCode()}</p>
          ) : (
            <p className="settings__status">
              {remoteStatus === "error" ? "Remote unavailable." : "Starting the remote…"}
            </p>
          )}
          <p className="settings__hint">
            Open <span className="simkl__url">{remotePageUrl()}</span>
          </p>
        </section>

        <section className="settings__section" aria-label="About">
          <h2 className="settings__section-title">About</h2>
          <p className="settings__hint">SwormHarbor · direct play · Tizen 9.0</p>
        </section>
      </div>
    </div>
  )
}

function ActionButton({
  focusKey,
  label,
  onSelect,
}: {
  focusKey: string
  label: string
  onSelect: () => void
}) {
  const { ref, focused } = useFocusable({
    focusKey,
    onEnterPress: onSelect,
    accessibilityLabel: label,
  })
  return (
    <button
      ref={ref}
      type="button"
      data-focused={focused}
      className="player__btn tv-focusable"
      aria-label={label}
      onClick={onSelect}
    >
      {label}
    </button>
  )
}

function ThemeCard({
  preset,
  active,
  onSelect,
}: {
  preset: ThemePreset
  active: boolean
  onSelect: () => void
}) {
  const { ref, focused } = useFocusable({
    focusKey: `theme-${preset.id}`,
    onEnterPress: onSelect,
    accessibilityLabel: `Theme ${preset.name}`,
  })
  return (
    <button
      ref={ref}
      type="button"
      data-focused={focused}
      data-active={active}
      className="theme-card tv-focusable"
      aria-pressed={active}
      aria-label={`Theme ${preset.name}`}
      onClick={onSelect}
    >
      <span className="theme-card__swatch" aria-hidden="true">
        {preset.swatch.map((color) => (
          <span key={color} className="theme-card__dot" style={{ background: color }} />
        ))}
      </span>
      <span className="theme-card__name">{preset.name}</span>
      <span className="theme-card__badge">{active ? "Active" : "Apply"}</span>
    </button>
  )
}
