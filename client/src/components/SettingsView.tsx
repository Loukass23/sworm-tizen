import { useCallback, useEffect, useRef, useState } from "react"
import { getCurrentFocusKey, setFocus, useBackKey, useFocusable, useScopeLayout } from "@/lib/navigation"
import { applyTheme, DEFAULT_THEME_ID, THEME_PRESETS, type ThemePreset } from "@/lib/themes"
import { setSetting, useSetting } from "@/lib/settings"
import { useSyncStatus, type SyncStatus } from "@/lib/settingsSync"
import { RoomNav } from "./shell/RoomNav"
import { ROOM_NAV_KEYS, roomNavKey, type RoomId } from "@/lib/rooms"
import {
  detectHarborBackups,
  exportHarborBackup,
  fetchProviders,
  fetchTrackingStatus,
  importHarborBackup,
  remotePageUrl,
  trackingConnect,
  trackingDisconnect,
  trackingPoll,
  triggerScan,
  type HarborDetectedFile,
  type ProvidersInfo,
  type TrackingStatus,
} from "@/lib/api"
import { getRemoteCode, refreshRemoteHost, useRemoteStatus } from "@/lib/remoteHost"
import { generateQrDataUrl } from "@/lib/qrcode"

interface SettingsViewProps {
  onNavigate: (room: RoomId) => void
  /** Notified after a connect/disconnect so the dashboard watchlist refreshes. */
  onTrackingChanged?: () => void
}

const REMOTE_REFRESH_KEY = "settings-remote-refresh"
const SIMKL_KEY = "settings-simkl"
const SCAN_KEY = "settings-scan"
const EXPORT_BACKUP_KEY = "settings-harbor-export"
const THEME_KEY = "theme"
const HARBOR_BACKUP_PREFIX = "settings-harbor-file-"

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
 * Settings room: companion remote pairing, tracking, Harbor backups, theme presets,
 * and stream source summaries.
 */
export function SettingsView({ onNavigate, onTrackingChanged }: SettingsViewProps) {
  const [providers, setProviders] = useState<ProvidersInfo | null>(null)
  const [status, setStatus] = useState<TrackingStatus | null>(null)
  const [pin, setPin] = useState<string | null>(null)
  const [verificationUrl, setVerificationUrl] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [scanMessage, setScanMessage] = useState<string | null>(null)

  // Harbor backup & phone QR states
  const [qrDataUrl, setQrDataUrl] = useState<string>("")
  const [backupFiles, setBackupFiles] = useState<HarborDetectedFile[]>([])
  const [backupMessage, setBackupMessage] = useState<string | null>(null)
  const [importing, setImporting] = useState(false)
  const [exporting, setExporting] = useState(false)

  const refresh = useCallback(async () => {
    const [providersResult, statusResult, backupsResult] = await Promise.allSettled([
      fetchProviders(),
      fetchTrackingStatus(),
      detectHarborBackups(),
    ])
    setProviders(providersResult.status === "fulfilled" ? providersResult.value : null)
    setStatus(statusResult.status === "fulfilled" ? statusResult.value : null)
    if (backupsResult.status === "fulfilled") {
      setBackupFiles(backupsResult.value.files)
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    void (async () => {
      const [providersResult, statusResult, backupsResult] = await Promise.allSettled([
        fetchProviders(),
        fetchTrackingStatus(),
        detectHarborBackups(),
      ])
      if (cancelled) return
      setProviders(providersResult.status === "fulfilled" ? providersResult.value : null)
      setStatus(statusResult.status === "fulfilled" ? statusResult.value : null)
      if (backupsResult.status === "fulfilled") {
        setBackupFiles(backupsResult.value.files)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  const activeTheme = useSetting(THEME_KEY, DEFAULT_THEME_ID)
  const sync = useSyncStatus()
  const remoteStatus = useRemoteStatus()
  const remoteCode = getRemoteCode()

  // Generate QR code data URL whenever remote code is available
  useEffect(() => {
    if (!remoteCode) return
    let cancelled = false
    const url = `${remotePageUrl()}?code=${encodeURIComponent(remoteCode)}`
    void generateQrDataUrl(url, 200).then((dataUrl) => {
      if (!cancelled) setQrDataUrl(dataUrl)
    })
    return () => {
      cancelled = true
    }
  }, [remoteCode])

  const backupKeys = backupFiles.map((_, i) => `${HARBOR_BACKUP_PREFIX}${i}`)
  const backupActionKeys = [...backupKeys, EXPORT_BACKUP_KEY]

  // Spatial grid layout: RoomNav -> Remote -> Tracking -> Backup -> Themes
  useScopeLayout("root", {
    mode: "grid",
    rows: [
      ROOM_NAV_KEYS,
      ...(remoteCode ? [[REMOTE_REFRESH_KEY]] : []),
      [SIMKL_KEY, SCAN_KEY],
      backupActionKeys,
      ...THEME_ROWS,
    ],
  })

  // When Settings mounts, ensure focus lands on the settings room chip if nothing is active
  useEffect(() => {
    const navKey = roomNavKey("settings")
    if (!getCurrentFocusKey()) {
      void setFocus(navKey)
    }
  }, [])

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

  const handleImportBackup = useCallback(
    async (filename?: string) => {
      setImporting(true)
      setBackupMessage("Importing Harbor backup…")
      try {
        const res = await importHarborBackup({ filename: filename ?? null })
        if (res.success) {
          setBackupMessage(
            `Imported: ${res.imported.settings} settings, ${res.imported.addons} addons, ${res.imported.favorites} favorites, ${res.imported.resume} resume.`,
          )
          await refresh()
          onTrackingChanged?.()
        } else {
          setBackupMessage("Import failed.")
        }
      } catch {
        setBackupMessage("Error importing backup.")
      } finally {
        setImporting(false)
      }
    },
    [refresh, onTrackingChanged],
  )

  const handleExportBackup = useCallback(async () => {
    setExporting(true)
    setBackupMessage("Exporting Harbor backup…")
    try {
      const res = await exportHarborBackup()
      if (res.filename) {
        setBackupMessage(`Exported backup as ${res.filename} in harbor-backup/`)
        await refresh()
      } else {
        setBackupMessage("Backup exported successfully.")
      }
    } catch {
      setBackupMessage("Error exporting backup.")
    } finally {
      setExporting(false)
    }
  }, [refresh])

  const handleRefreshRemote = useCallback(async () => {
    await refreshRemoteHost()
  }, [])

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
          <p className="settings__subtitle">Companion remote, tracking, backup, and appearance.</p>
        </header>

        <section className="settings__section" aria-label="Remote">
          <h2 className="settings__section-title">Phone remote</h2>
          {remoteCode ? (
            <div className="settings__remote-pair">
              {remoteCode && qrDataUrl ? (
                <img
                  className="settings__qr"
                  src={qrDataUrl}
                  alt={`QR code to pair remote with code ${remoteCode}`}
                  width={200}
                  height={200}
                />
              ) : null}
              <div className="settings__remote-info">
                <p className="settings__hint">
                  Scan the QR code with your phone camera, or open
                  <span className="simkl__url"> {remotePageUrl()}</span>
                </p>
                <p className="settings__code">{remoteCode}</p>
                <div className="settings__actions">
                  <ActionButton
                    focusKey={REMOTE_REFRESH_KEY}
                    label="New pairing code"
                    onSelect={handleRefreshRemote}
                  />
                </div>
              </div>
            </div>
          ) : (
            <p className="settings__status">
              {remoteStatus === "error" ? "Remote unavailable." : "Starting the remote…"}
            </p>
          )}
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

        <section className="settings__section" aria-label="Harbor Backup">
          <h2 className="settings__section-title">Harbor Backup</h2>
          {backupFiles.length > 0 ? (
            <>
              <p className="settings__hint">
                Found {backupFiles.length} Harbor backup file(s). Import to restore addons,
                favorites, and watch progress.
              </p>
              <div className="settings__actions">
                {backupFiles.map((file, idx) => (
                  <ActionButton
                    key={file.name}
                    focusKey={`${HARBOR_BACKUP_PREFIX}${idx}`}
                    label={importing ? "Importing…" : `Import ${file.name}`}
                    onSelect={() => handleImportBackup(file.name)}
                  />
                ))}
                <ActionButton
                  focusKey={EXPORT_BACKUP_KEY}
                  label={exporting ? "Exporting…" : "Export backup"}
                  onSelect={handleExportBackup}
                />
              </div>
            </>
          ) : (
            <>
              <p className="settings__hint">
                No <code>.harbx</code> backup detected in <code>harbor-backup/</code>.
              </p>
              <div className="settings__actions">
                <ActionButton
                  focusKey={EXPORT_BACKUP_KEY}
                  label={exporting ? "Exporting…" : "Export backup"}
                  onSelect={handleExportBackup}
                />
              </div>
            </>
          )}
          {backupMessage && <p className="settings__hint">{backupMessage}</p>}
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

        <section className="settings__section" aria-label="Sources">
          <h2 className="settings__section-title">Sources</h2>
          {providers && providers.addons.length > 0 ? (
            <ul className="settings__list">
              {providers.addons.map((addon) => (
                <li key={addon.url} className="settings__row">
                  <span className="settings__row-label">Addon</span>
                  <span className="settings__row-value">
                    {addon.name ? (addon.name !== addon.host ? `${addon.name} · ${addon.host}` : addon.name) : addon.host}
                  </span>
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

        <section className="settings__section" aria-label="About">
          <h2 className="settings__section-title">About</h2>
          <p className="settings__hint">SwormHarbor · direct play · Tizen 8.0+</p>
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
  const elRef = useRef<HTMLButtonElement | null>(null)
  const { ref, focused } = useFocusable({
    focusKey,
    onEnterPress: onSelect,
    accessibilityLabel: label,
  })

  useEffect(() => {
    if (focused && elRef.current) {
      try {
        elRef.current.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "smooth" })
      } catch {
        // Safe fallback in test or headless environments
      }
    }
  }, [focused])

  const setRefs = useCallback(
    (el: HTMLButtonElement | null) => {
      elRef.current = el
      ref(el)
    },
    [ref],
  )

  return (
    <button
      ref={setRefs}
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
  const elRef = useRef<HTMLButtonElement | null>(null)
  const { ref, focused } = useFocusable({
    focusKey: `theme-${preset.id}`,
    onEnterPress: onSelect,
    accessibilityLabel: `Theme ${preset.name}`,
  })

  useEffect(() => {
    if (focused && elRef.current) {
      try {
        elRef.current.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "smooth" })
      } catch {
        // Safe fallback in test or headless environments
      }
    }
  }, [focused])

  const setRefs = useCallback(
    (el: HTMLButtonElement | null) => {
      elRef.current = el
      ref(el)
    },
    [ref],
  )

  return (
    <button
      ref={setRefs}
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
