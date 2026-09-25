import { useCallback, useEffect, useState } from "react"
import { setFocus, useBackKey, useFocusable, useScopeLayout } from "@/lib/navigation"
import {
  fetchSimklStatus,
  simklConnect,
  simklDisconnect,
  simklPoll,
  type SimklStatus,
} from "@/lib/api"

interface SimklViewProps {
  onBack: () => void
  onChanged: () => void
}

/**
 * Simkl connection screen. The backend owns the OAuth device-code flow; this
 * view just starts it, shows the code/URL, polls until authorized, and can
 * disconnect. No token ever reaches the client.
 */
export function SimklView({ onBack, onChanged }: SimklViewProps) {
  const [status, setStatus] = useState<SimklStatus | null>(null)
  const [loading, setLoading] = useState(true)
  const [pin, setPin] = useState<string | null>(null)
  const [verificationUrl, setVerificationUrl] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const apply = useCallback((next: SimklStatus | null) => {
    setStatus(next)
    setLoading(false)
  }, [])

  const refresh = useCallback(async () => {
    try {
      apply(await fetchSimklStatus())
    } catch {
      apply(null)
    }
  }, [apply])

  useEffect(() => {
    let cancelled = false
    fetchSimklStatus()
      .then((next) => {
        if (!cancelled) apply(next)
      })
      .catch(() => {
        if (!cancelled) apply(null)
      })
    return () => {
      cancelled = true
    }
  }, [apply])

  const connect = useCallback(async () => {
    setBusy(true)
    setError(null)
    try {
      const result = await simklConnect()
      setPin(result.user_code)
      setVerificationUrl(result.verification_url)
    } catch {
      setError("Could not start the Simkl connection.")
    } finally {
      setBusy(false)
    }
  }, [])

  const poll = useCallback(async () => {
    setBusy(true)
    setError(null)
    try {
      const result = await simklPoll()
      if (result.connected) {
        setPin(null)
        onChanged()
        await refresh()
      } else {
        setError("Not authorized yet. Enter the code at the link, then check again.")
      }
    } catch {
      setError("Check failed. Try again.")
    } finally {
      setBusy(false)
    }
  }, [onChanged, refresh])

  const disconnect = useCallback(async () => {
    setBusy(true)
    await simklDisconnect()
    setPin(null)
    onChanged()
    await refresh()
    setBusy(false)
  }, [onChanged, refresh])

  const cancel = useCallback(() => {
    setPin(null)
    setError(null)
  }, [])

  useBackKey(onBack)

  useScopeLayout("root", { mode: "grid", rows: [["simkl-back"], ["simkl-action"]] })
  useEffect(() => {
    void setFocus("simkl-action")
  }, [])

  const connected = status?.connected === true

  return (
    <div className="simkl">
      <header className="simkl__header">
        <h1 className="simkl__title">Simkl</h1>
        <p className="simkl__subtitle">Sync watch progress and history with Simkl.</p>
      </header>

      <div className="simkl__body">
        {loading ? (
          <p className="simkl__status">Loading…</p>
        ) : !status?.configured ? (
          <p className="simkl__status">
            Simkl is not configured. Set <code>SIMKL_CLIENT_ID</code> on the backend.
          </p>
        ) : connected ? (
          <p className="simkl__status">
            Connected{status.user ? ` as ${status.user}` : ""}.
          </p>
        ) : pin ? (
          <div className="simkl__pin">
            <p className="simkl__status">
              On a phone or computer, open{" "}
              <span className="simkl__url">{verificationUrl ?? "simkl.com/apps/pin/"}</span> and
              enter this code:
            </p>
            <p className="simkl__code" aria-label={`Code: ${pin}`}>
              {pin}
            </p>
          </div>
        ) : (
          <p className="simkl__status">Not connected. Choose “Connect” to link your account.</p>
        )}

        {error && <p className="simkl__error">{error}</p>}

        <div className="simkl__actions">
          <BackButton onSelect={pin && !connected ? cancel : onBack} label={pin && !connected ? "Cancel" : "Back"} />
          <ActionButton
            busy={busy}
            label={connected ? "Disconnect" : pin ? "Check" : "Connect"}
            onSelect={() => {
              if (connected) void disconnect()
              else if (pin) void poll()
              else void connect()
            }}
          />
        </div>
      </div>
    </div>
  )
}

function BackButton({ onSelect, label }: { onSelect: () => void; label: string }) {
  const { ref, focused } = useFocusable({
    focusKey: "simkl-back",
    onEnterPress: onSelect,
    accessibilityLabel: label,
  })
  return (
    <button
      ref={ref}
      type="button"
      data-focused={focused}
      className="player__btn tv-focusable"
      onClick={onSelect}
    >
      {label}
    </button>
  )
}

function ActionButton({
  onSelect,
  label,
  busy,
}: {
  onSelect: () => void
  label: string
  busy: boolean
}) {
  const { ref, focused } = useFocusable({
    focusKey: "simkl-action",
    onEnterPress: onSelect,
    accessibilityLabel: label,
  })
  return (
    <button
      ref={ref}
      type="button"
      data-focused={focused}
      className="player__btn tv-focusable"
      onClick={onSelect}
    >
      {busy ? "…" : label}
    </button>
  )
}
