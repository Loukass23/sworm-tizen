import { useCallback, useEffect, useState } from "react"
import { setFocus, useBackKey, useFocusable, useScopeLayout } from "@/lib/navigation"
import { RoomNav } from "./shell/RoomNav"
import { ROOM_NAV_KEYS, type RoomId } from "@/lib/rooms"
import {
  fetchProviders,
  fetchSimklStatus,
  simklConnect,
  simklDisconnect,
  simklPoll,
  triggerScan,
  type ProvidersInfo,
  type SimklStatus,
} from "@/lib/api"

interface SettingsViewProps {
  onNavigate: (room: RoomId) => void
  /** Notified after a connect/disconnect so the dashboard watchlist refreshes. */
  onSimklChanged?: () => void
}

const SIMKL_KEY = "settings-simkl"
const SCAN_KEY = "settings-scan"

/**
 * Settings room: configured stream sources (read-only), the Simkl device-code
 * connection, and a library rescan. Sworm keeps all secrets on the backend, so
 * this screen only ever renders non-sensitive summaries.
 */
export function SettingsView({ onNavigate, onSimklChanged }: SettingsViewProps) {
  const [providers, setProviders] = useState<ProvidersInfo | null>(null)
  const [status, setStatus] = useState<SimklStatus | null>(null)
  const [pin, setPin] = useState<string | null>(null)
  const [verificationUrl, setVerificationUrl] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [scanMessage, setScanMessage] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    const [providersResult, statusResult] = await Promise.allSettled([
      fetchProviders(),
      fetchSimklStatus(),
    ])
    setProviders(providersResult.status === "fulfilled" ? providersResult.value : null)
    setStatus(statusResult.status === "fulfilled" ? statusResult.value : null)
  }, [])

  useEffect(() => {
    let cancelled = false
    void (async () => {
      const [providersResult, statusResult] = await Promise.allSettled([
        fetchProviders(),
        fetchSimklStatus(),
      ])
      if (cancelled) return
      setProviders(providersResult.status === "fulfilled" ? providersResult.value : null)
      setStatus(statusResult.status === "fulfilled" ? statusResult.value : null)
    })()
    return () => {
      cancelled = true
    }
  }, [])

  useScopeLayout("root", { mode: "grid", rows: [ROOM_NAV_KEYS, [SIMKL_KEY, SCAN_KEY]] })
  useEffect(() => {
    void setFocus(SIMKL_KEY)
  }, [])
  useBackKey(() => onNavigate("home"))

  const connected = status?.connected === true

  const act = useCallback(async () => {
    setBusy(true)
    setError(null)
    try {
      if (connected) {
        await simklDisconnect()
        await refresh()
        onSimklChanged?.()
      } else if (pin) {
        const result = await simklPoll()
        if (result.connected) {
          setPin(null)
          await refresh()
          onSimklChanged?.()
        } else {
          setError("Not authorized yet. Enter the code at the link, then check again.")
        }
      } else {
        const result = await simklConnect()
        setPin(result.user_code)
        setVerificationUrl(result.verification_url)
      }
    } catch {
      setError("Simkl request failed. Try again.")
    } finally {
      setBusy(false)
    }
  }, [connected, pin, refresh, onSimklChanged])

  const rescan = useCallback(async () => {
    setScanMessage("Scanning…")
    await triggerScan()
    setScanMessage("Rescan requested. New titles appear shortly.")
  }, [])

  const actionLabel = connected ? "Disconnect" : pin ? "Check" : "Connect"

  return (
    <div className="settings">
      <div className="settings__scroll">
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
            Simkl:{" "}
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

        <section className="settings__section" aria-label="About">
          <h2 className="settings__section-title">About</h2>
          <p className="settings__hint">Sworm · direct play · Tizen 9.0</p>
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
