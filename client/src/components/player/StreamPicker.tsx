import { useEffect } from "react"
import { FocusContext, setFocus, useFocusable, useScopeLayout } from "@/lib/navigation"
import type { PickableStream } from "@/lib/streamPicker"

const STREAMS_FOCUS_KEY = "player-streams-panel"

interface StreamPickerProps {
  streams: PickableStream[]
  activeUrl: string | null
  loading: boolean
  onSelect: (stream: PickableStream) => void
  onClose: () => void
}

/**
 * TV-navigable stream picker, trapped inside a `FocusContext`
 * `isFocusBoundary` (mirroring `AudioTracksPanel`) so the D-pad cannot escape
 * to the transport controls while the panel is open. Rows are ordered
 * best-first; each carries its quality/audio/size metadata and tier badge.
 */
export function StreamPicker({
  streams,
  activeUrl,
  loading,
  onSelect,
  onClose,
}: StreamPickerProps) {
  const { ref: panelRef } = useFocusable({
    focusKey: STREAMS_FOCUS_KEY,
    focusable: false,
    trackChildren: true,
    saveLastFocusedChild: true,
    isFocusBoundary: true,
  })

  const { ref: closeRef, focused: closeFocused } = useFocusable({
    focusKey: "player-streams-close",
    onEnterPress: onClose,
  })

  useScopeLayout(STREAMS_FOCUS_KEY, { mode: "column" })

  // Focus the top (best) candidate once loaded, else the close button.
  useEffect(() => {
    if (loading) return
    void setFocus(streams.length > 0 ? "player-stream-0" : "player-streams-close")
  }, [loading, streams])

  return (
    <FocusContext.Provider value={STREAMS_FOCUS_KEY}>
      <div className="player__panel-scrim" role="dialog" aria-modal="true" aria-label="Streams">
        <div ref={panelRef} className="player__panel player__panel--streams">
          <p className="player__panel-title">Streams</p>
          {loading ? (
            <p className="player__panel-empty">Finding sources…</p>
          ) : streams.length === 0 ? (
            <p className="player__panel-empty">No other sources found.</p>
          ) : (
            <ul className="player__panel-list">
              {streams.map((stream, index) => (
                <StreamRow
                  key={`${stream.url}-${index}`}
                  index={index}
                  stream={stream}
                  active={stream.url === activeUrl}
                  onSelect={onSelect}
                />
              ))}
            </ul>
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

interface StreamRowProps {
  index: number
  stream: PickableStream
  active: boolean
  onSelect: (stream: PickableStream) => void
}

function StreamRow({ index, stream, active, onSelect }: StreamRowProps) {
  const { ref, focused } = useFocusable({
    focusKey: `player-stream-${index}`,
    onEnterPress: () => onSelect(stream),
  })

  return (
    <li>
      <button
        ref={ref}
        type="button"
        data-focused={focused}
        data-active={active}
        className="player__panel-item player__stream tv-focusable"
        onClick={() => onSelect(stream)}
      >
        <span className="player__stream-main">
          <span className="player__stream-title">{stream.title}</span>
          {stream.meta && <span className="player__stream-meta">{stream.meta}</span>}
        </span>
        <span className="player__stream-tags">
          {stream.tier && <span className="player__stream-tier">{tierLabel(stream.tier)}</span>}
          {active && (
            <span className="player__panel-check" aria-label="Playing">
              ✓
            </span>
          )}
        </span>
      </button>
    </li>
  )
}

function tierLabel(tier: string): string {
  return tier.replace(/_/g, " ")
}
