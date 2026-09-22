import { useCallback, useEffect, useRef, useState } from "react"
import { setFocus, useBackKey, useFocusable } from "@/lib/navigation"
import { savePlaybackProgress, type MediaDetail } from "@/lib/api"
import { formatDuration } from "@/lib/theme"
import { MediaSurface, type MediaSurfaceHandle } from "./MediaSurface"

interface PlayerScreenProps {
  media: MediaDetail
  onBack: () => void
}

const OSD_HIDE_DELAY = 3500
const SEEK_STEP_SECONDS = 15
const PROGRESS_SAVE_INTERVAL = 5000
const UI_UPDATE_INTERVAL = 250

export function PlayerScreen({ media, onBack }: PlayerScreenProps) {
  const surfaceRef = useRef<MediaSurfaceHandle>(null)

  const [playing, setPlaying] = useState(true)
  const [time, setTime] = useState(media.resume?.position_ms ? media.resume.position_ms / 1000 : 0)
  const [duration, setDuration] = useState(0)
  const [osdVisible, setOsdVisible] = useState(true)
  const [activity, setActivity] = useState(0)
  const [buffering, setBuffering] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)

  // Playback bookkeeping kept in refs so teardown always has the latest values.
  const lastPositionRef = useRef(media.resume?.position_ms ?? 0)
  const lastDurationRef = useRef(media.duration_ms ?? 0)
  const finishedRef = useRef(false)
  const uiTickRef = useRef(0)

  const startPosition = media.resume?.position_ms ? media.resume.position_ms / 1000 : 0

  useBackKey(onBack)

  const showOsd = useCallback(() => {
    setOsdVisible(true)
    setActivity((value) => value + 1)
  }, [])

  const persist = useCallback(
    (completed: boolean) => {
      const position = Math.max(0, Math.round(lastPositionRef.current))
      const durationMs = Math.round(lastDurationRef.current)
      if (!completed && position <= 0) return
      void savePlaybackProgress({
        media_id: media.id,
        position_ms: position,
        duration_ms: durationMs > 0 ? durationMs : null,
        completed,
      })
    },
    [media.id],
  )

  // Throttled save while playing, plus an immediate save on unmount/exit.
  useEffect(() => {
    const id = window.setInterval(() => {
      if (!finishedRef.current) persist(false)
    }, PROGRESS_SAVE_INTERVAL)
    return () => {
      window.clearInterval(id)
      if (!finishedRef.current) persist(false)
    }
  }, [persist])

  // Auto-hide the OSD only while playing; user activity restarts the timer.
  useEffect(() => {
    if (!osdVisible || !playing) return
    const id = window.setTimeout(() => setOsdVisible(false), OSD_HIDE_DELAY)
    return () => window.clearTimeout(id)
  }, [osdVisible, playing, activity])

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
    showOsd()
  }, [playing, showOsd])

  const seekBy = useCallback(
    (delta: number) => {
      surfaceRef.current?.seekBy(delta)
      showOsd()
    },
    [showOsd],
  )

  const handleTimeUpdate = useCallback((next: number, total: number) => {
    lastPositionRef.current = next * 1000
    if (total > 0) lastDurationRef.current = total * 1000
    const now = performance.now()
    if (now - uiTickRef.current < UI_UPDATE_INTERVAL) return
    uiTickRef.current = now
    setTime(next)
    setDuration(total)
  }, [])

  const handleBuffering = useCallback((isBuffering: boolean) => setBuffering(isBuffering), [])

  const handleError = useCallback((message: string) => {
    setBuffering(false)
    setError(message)
  }, [])

  const handleEnded = useCallback(() => {
    finishedRef.current = true
    persist(true)
    onBack()
  }, [persist, onBack])

  const retry = useCallback(() => {
    finishedRef.current = false
    setError(null)
    setBuffering(true)
    setAttempt((value) => value + 1)
  }, [])

  const { ref: seekRef, focused: seekFocused } = useFocusable({
    focusKey: "player-seek",
    onEnterPress: () => togglePlay(),
    onFocus: showOsd,
    onArrowPress: (direction) => {
      if (direction === "left") {
        seekBy(-SEEK_STEP_SECONDS)
        return false
      }
      if (direction === "right") {
        seekBy(SEEK_STEP_SECONDS)
        return false
      }
      return true
    },
  })

  const { ref: playPauseRef, focused: playPauseFocused } = useFocusable({
    focusKey: "player-playpause",
    onEnterPress: () => togglePlay(),
    onFocus: showOsd,
    onArrowPress: (direction) => {
      if (direction === "left") {
        seekBy(-SEEK_STEP_SECONDS)
        return false
      }
      if (direction === "right") {
        seekBy(SEEK_STEP_SECONDS)
        return false
      }
      return true
    },
  })

  const { ref: backRef, focused: backFocused } = useFocusable({
    focusKey: "player-back",
    onEnterPress: () => onBack(),
    onFocus: showOsd,
  })

  const { ref: retryRef, focused: retryFocused } = useFocusable({
    focusKey: "player-retry",
    onEnterPress: () => retry(),
  })

  const { ref: errorBackRef, focused: errorBackFocused } = useFocusable({
    focusKey: "player-error-back",
    onEnterPress: () => onBack(),
  })

  // Route initial / post-error focus.
  useEffect(() => {
    void setFocus(error ? "player-retry" : "player-seek")
  }, [error, attempt])

  const progressRatio = duration > 0 ? Math.min(1, Math.max(0, time / duration)) : 0
  const elapsed = formatDuration(time * 1000)
  const remaining =
    duration > 0 ? `-${formatDuration(Math.max(0, (duration - time) * 1000))}` : formatDuration(duration * 1000)

  return (
    <div className="player">
      <MediaSurface
        key={attempt}
        ref={surfaceRef}
        src={media.stream_url}
        startPosition={startPosition}
        onTimeUpdate={handleTimeUpdate}
        onPlayStateChange={setPlaying}
        onBufferingChange={handleBuffering}
        onEnded={handleEnded}
        onError={handleError}
      />

      {buffering && !error && (
        <div className="player__buffering" aria-hidden="true">
          <div className="player__spinner" />
        </div>
      )}

      {error ? (
        <div className="player__error" role="alert">
          <p className="player__error-title">Unable to play this title</p>
          <p className="player__error-message">{error}</p>
          <div className="player__error-actions">
            <button
              ref={retryRef}
              type="button"
              data-focused={retryFocused}
              className="player__btn tv-focusable"
              onClick={retry}
            >
              Retry
            </button>
            <button
              ref={errorBackRef}
              type="button"
              data-focused={errorBackFocused}
              className="player__btn tv-focusable"
              onClick={onBack}
            >
              Back
            </button>
          </div>
        </div>
      ) : (
        <div className={`player__osd${osdVisible ? " player__osd--visible" : ""}`}>
          <div className="player__osd-top">
            <span className="player__title">{media.title}</span>
            <span className="player__time">
              {elapsed} / {formatDuration(duration * 1000)}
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

            <span className="player__time player__time--elapsed">{elapsed}</span>

            <div
              ref={seekRef}
              data-focused={seekFocused}
              className="player__scrub tv-focusable"
              role="slider"
              aria-label="Seek"
              aria-valuemin={0}
              aria-valuemax={Math.round(duration)}
              aria-valuenow={Math.round(time)}
            >
              <div className="player__progress">
                <div
                  className="player__progress-fill"
                  style={{ transform: `scaleX(${progressRatio})` }}
                />
              </div>
            </div>

            <span className="player__time player__time--remaining">{remaining}</span>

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
      )}
    </div>
  )
}
