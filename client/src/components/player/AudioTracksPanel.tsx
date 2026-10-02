import { useEffect } from "react"
import { FocusContext, setFocus, useFocusable, useScopeLayout } from "@/lib/navigation"
import type { AudioTrack } from "./audioTracks"

const AUDIO_FOCUS_KEY = "player-audio-panel"

interface AudioTracksPanelProps {
  tracks: AudioTrack[]
  activeIndex: number | null
  onSelect: (index: number) => void
  onClose: () => void
}

/**
 * TV-navigable audio-language picker. Trapped inside a `FocusContext`
 * `isFocusBoundary` (mirroring `ExitDialog`) so the D-pad cannot escape to the
 * transport controls while the panel is open.
 */
export function AudioTracksPanel({
  tracks,
  activeIndex,
  onSelect,
  onClose,
}: AudioTracksPanelProps) {
  const { ref: panelRef } = useFocusable({
    focusKey: AUDIO_FOCUS_KEY,
    focusable: false,
    trackChildren: true,
    saveLastFocusedChild: true,
    isFocusBoundary: true,
  })

  const { ref: closeRef, focused: closeFocused } = useFocusable({
    focusKey: "player-audio-close",
    onEnterPress: onClose,
  })

  useScopeLayout(AUDIO_FOCUS_KEY, { mode: "column" })

  // Focus the active track when known, otherwise the first available one.
  useEffect(() => {
    const target =
      activeIndex != null && tracks.some((track) => track.index === activeIndex)
        ? `player-audio-track-${activeIndex}`
        : tracks.length > 0
          ? `player-audio-track-${tracks[0].index}`
          : "player-audio-close"
    void setFocus(target)
  }, [activeIndex, tracks])

  return (
    <FocusContext.Provider value={AUDIO_FOCUS_KEY}>
      <div className="player__panel-scrim" role="dialog" aria-modal="true" aria-label="Audio language">
        <div ref={panelRef} className="player__panel">
          <p className="player__panel-title">Audio</p>
          {tracks.length === 0 ? (
            <p className="player__panel-empty">No alternate audio tracks available.</p>
          ) : (
            <ul className="player__panel-list">
              {tracks.map((track) => (
                <AudioTrackRow
                  key={track.index}
                  track={track}
                  active={track.index === activeIndex}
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

interface AudioTrackRowProps {
  track: AudioTrack
  active: boolean
  onSelect: (index: number) => void
}

function AudioTrackRow({ track, active, onSelect }: AudioTrackRowProps) {
  const { ref, focused } = useFocusable({
    focusKey: `player-audio-track-${track.index}`,
    onEnterPress: () => onSelect(track.index),
  })

  const detail = [track.codec, track.channels ? `${track.channels} ch` : null]
    .filter(Boolean)
    .join(" · ")

  return (
    <li>
      <button
        ref={ref}
        type="button"
        data-focused={focused}
        data-active={active}
        className="player__panel-item tv-focusable"
        onClick={() => onSelect(track.index)}
      >
        <span className="player__audio-main">
          <span className="player__audio-label">{track.label}</span>
          {detail && <span className="player__audio-meta">{detail}</span>}
        </span>
        {active && (
          <span className="player__panel-check" aria-label="Selected">
            ✓
          </span>
        )}
      </button>
    </li>
  )
}
