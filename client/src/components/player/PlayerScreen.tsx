import { useCallback, useEffect, useRef, useState } from "react"
import { setFocus, useBackKey, useFocusable } from "@/lib/navigation"
import type { MediaDetail } from "@/lib/api"
import { formatDuration } from "@/lib/theme"
import { MediaSurface, type MediaSurfaceHandle } from "./MediaSurface"

interface PlayerScreenProps {
  media: MediaDetail
  onBack: () => void
}

const OSD_HIDE_DELAY = 3500

export function PlayerScreen({ media, onBack }: PlayerScreenProps) {
  const surfaceRef = useRef<MediaSurfaceHandle>(null)
  const [playing, setPlaying] = useState(true)
  const [time, setTime] = useState(media.resume?.position_ms ? media.resume.position_ms / 1000 : 0)
  const [duration, setDuration] = useState(0)
  const [osdVisible, setOsdVisible] = useState(true)

  useBackKey(onBack)

  const showOsd = useCallback(() => setOsdVisible(true), [])

  // Auto-hide the OSD after a period of inactivity.
  useEffect(() => {
    if (!osdVisible) return
    const id = window.setTimeout(() => setOsdVisible(false), OSD_HIDE_DELAY)
    return () => window.clearTimeout(id)
  }, [osdVisible, time, playing])

  const togglePlay = useCallback(() => {
    const surface = surfaceRef.current
    if (!surface) return
    if (playing) {
      surface.pause()
      setPlaying(false)
    } else {
      void surface.play()
      setPlaying(true)
    }
    setOsdVisible(true)
  }, [playing])

  const seekBy = useCallback((delta: number) => {
    const surface = surfaceRef.current
    if (!surface) return
    const current = surface.getCurrentTime()
    surface.seek(Math.max(0, current + delta))
    setOsdVisible(true)
  }, [])

  const handleTimeUpdate = useCallback((next: number, total: number) => {
    setTime(next)
    setDuration(total)
  }, [])

  // Focus the back control once the player has mounted.
  useEffect(() => {
    void setFocus("player-back")
  }, [])

  const { ref: backRef, focused: backFocused } = useFocusable({
    focusKey: "player-back",
    onEnterPress: () => onBack(),
    onFocus: showOsd,
  })

  const { ref: playPauseRef, focused: playPauseFocused } = useFocusable({
    focusKey: "player-playpause",
    onEnterPress: () => togglePlay(),
    onFocus: showOsd,
    onArrowPress: (direction) => {
      if (direction === "left") {
        seekBy(-15)
        return false
      }
      if (direction === "right") {
        seekBy(15)
        return false
      }
      return true
    },
  })

  const progress = duration > 0 ? (time / duration) * 100 : 0

  return (
    <div className="player">
      <MediaSurface
        ref={surfaceRef}
        src={media.stream_url}
        onTimeUpdate={handleTimeUpdate}
        onPlayStateChange={setPlaying}
        onEnded={onBack}
      />

      <div className={`player__osd${osdVisible ? " player__osd--visible" : ""}`}>
        <div className="player__osd-top">
          <span className="player__title">{media.title}</span>
          <span className="player__time">
            {formatDuration(time * 1000)} / {formatDuration(duration * 1000)}
          </span>
        </div>

        <div className="player__controls">
          <button
            ref={backRef}
            type="button"
            data-focused={backFocused}
            className="player__btn tv-focusable"
            onClick={onBack}
          >
            Back
          </button>

          <div className="player__progress">
            <div className="player__progress-fill" style={{ width: `${progress}%` }} />
          </div>

          <button
            ref={playPauseRef}
            type="button"
            data-focused={playPauseFocused}
            className="player__btn tv-focusable"
            onClick={togglePlay}
          >
            {playing ? "Pause" : "Play"}
          </button>
        </div>
      </div>
    </div>
  )
}
