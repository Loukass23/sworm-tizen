import { useEffect } from "react"
import { FocusContext, setFocus, useFocusable, useScopeLayout } from "@/lib/navigation"
import type { MediaDetail } from "@/lib/api"
import { formatBytes, formatDuration } from "@/lib/theme"

const INFO_FOCUS_KEY = "player-info"

interface PlayerInfoOverlayProps {
  media: MediaDetail
  onClose: () => void
}

/**
 * Stream diagnostics overlay (codec, resolution, size, source).
 *
 * Local files carry their metadata in the top-level `MediaDetail` fields;
 * remotely-resolved streams additionally expose a parsed `stream` object. Both
 * are merged here so the panel works for either source.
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
  const resolution = stream?.resolution ?? media.resolution
  const sizeBytes = stream?.size_bytes ?? (media.size_bytes > 0 ? media.size_bytes : null)
  const source = stream ? (stream.via ?? "Remote") : "Local"
  const duration = formatDuration(media.duration_ms)

  const rows: Array<[string, string | null | undefined]> = [
    ["Source", source],
    ["Quality", stream?.quality],
    ["Resolution", resolution],
    ["Codec", stream?.codec],
    ["Size", formatBytes(sizeBytes)],
    ["Duration", duration],
    ["Container", media.mime_type],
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
