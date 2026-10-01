import { useEffect, useState } from "react"
import { FocusContext, setFocus, useFocusable, useScopeLayout } from "@/lib/navigation"
import type { Playable } from "@/lib/api"
import { rankStreams } from "@/lib/streamScore"
import { formatBytes } from "@/lib/theme"

const INFO_FOCUS_KEY = "player-info"

interface PlayerInfoOverlayProps {
  media: Playable
  onClose: () => void
}

/**
 * Stream diagnostics overlay (codec, resolution, size, source), derived from the
 * resolved stream's release metadata.
 *
 * Trapped in a `FocusContext` boundary (like `ExitDialog`) so D-pad focus stays
 * on the close action while the overlay is shown.
 */
export function PlayerInfoOverlay({ media, onClose }: PlayerInfoOverlayProps) {
  const { ref: rootRef } = useFocusable({
    focusKey: INFO_FOCUS_KEY,
    focusable: false,
    trackChildren: true,
    saveLastFocusedChild: true,
    isFocusBoundary: true,
  })

  const { ref: closeRef, focused: closeFocused } = useFocusable({
    focusKey: "player-info-close",
    onEnterPress: onClose,
  })

  useEffect(() => {
    void setFocus("player-info-close")
  }, [])

  useScopeLayout(INFO_FOCUS_KEY, { mode: "auto" })

  const stream = media.stream ?? null
  const sizeBytes = stream?.size_bytes ?? null
  const source = stream?.via ?? "Remote"

  // Recomputed on-device by the WASM ranker: a trust rejection means the
  // release is incompatible, otherwise higher is better for this TV.
  const [compat, setCompat] = useState<number | null>(null)
  const releaseText = stream?.description ?? stream?.name ?? ""
  const streamName = stream?.name ?? ""
  useEffect(() => {
    if (!releaseText) return
    let cancelled = false
    void (async () => {
      try {
        const result = await rankStreams([
          { name: streamName || undefined, title: releaseText, description: releaseText },
        ])
        if (cancelled) return
        const primary = result.picker.primary
        setCompat(result.rejected.length > 0 || !primary ? 0 : (primary.score ?? 0))
      } catch {
        // WASM unavailable — leave the row blank rather than a stale score.
        if (!cancelled) setCompat(null)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [releaseText, streamName])
  const compatLabel =
    !releaseText || compat == null
      ? null
      : compat === 0
        ? "Incompatible"
        : `${Math.round(compat)} pts`

  const rows: Array<[string, string | null | undefined]> = [
    ["Source", source],
    ["Quality", stream?.quality],
    ["Resolution", stream?.resolution],
    ["Codec", stream?.codec],
    ["Size", formatBytes(sizeBytes)],
    ["Compatibility", compatLabel],
  ]

  return (
    <FocusContext.Provider value={INFO_FOCUS_KEY}>
      <div className="player__panel-scrim" role="dialog" aria-modal="true" aria-label="Stream info">
        <div ref={rootRef} className="player__panel player__panel--info">
          <p className="player__panel-title">{media.title}</p>
          <dl className="player__info-list">
            {rows
              .filter(([, value]) => value != null && value !== "")
              .map(([label, value]) => (
                <div key={label} className="player__info-row">
                  <dt>{label}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
          </dl>
          {stream?.description && (
            <p className="player__info-description">{stream.description}</p>
          )}
          <div className="player__panel-actions">
            <button
              ref={closeRef}
              type="button"
              data-focused={closeFocused}
              className="player__btn tv-focusable"
              onClick={onClose}
            >
              Close
            </button>
          </div>
        </div>
      </div>
    </FocusContext.Provider>
  )
}
