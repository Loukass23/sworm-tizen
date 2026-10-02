import { useCallback, useEffect, useRef, useState } from "react"
import { setFocus, useBackKey, useFocusable, useInfoKey, useMediaKeys, useScopeLayout } from "@/lib/navigation"
import {
  fetchStreamCandidates,
  saveCatalogProgress,
  savePlaybackProgress,
  trackingScrobble,
  type CandidatesInput,
  type Playable,
} from "@/lib/api"
import { rankStreams, type RawStream } from "@/lib/streamScore"
import { formatDuration } from "@/lib/theme"
import { MediaSurface, type MediaSurfaceHandle } from "./MediaSurface"
import type { AudioTrack } from "./audioTracks"
import { AudioTracksPanel } from "./AudioTracksPanel"
import { PlayerInfoOverlay } from "./PlayerInfoOverlay"
import { StreamPicker } from "./StreamPicker"
import { ExitDialog } from "@/components/ExitDialog"
import {
  pickableFromCandidate,
  pickableFromScored,
  type PickableStream,
} from "@/lib/streamPicker"
import {
  idleSnapshot,
  publishSnapshot,
  REMOTE_PROTO,
  subscribeRemoteCommands,
} from "@/lib/remoteHost"

interface PlayerScreenProps {
  media: Playable
  onBack: () => void
}

const OSD_HIDE_DELAY = 3500
const SEEK_STEP_SECONDS = 15
/** Harbor's default `playerSeekBack10` / forward step, used by the remote keys. */
const MEDIA_SEEK_STEP_SECONDS = 10
const PROGRESS_SAVE_INTERVAL = 5000
const UI_UPDATE_INTERVAL = 250
/**
 * If the stream stays buffering without the playhead advancing for this long,
 * surface the error/retry surface instead of spinning forever (slow/uncached
 * torrent). AVPlay has its own buffering timeout; this also covers the HTML5
 * fallback and a stalled `onbufferingstart`.
 */
const BUFFER_STALL_MS = 45_000

/**
 * Best-effort fullscreen toggle for the remote's blue key (Harbor's `f`
 * fullscreen action). A TV app is already fullscreen, so this is a no-op where
 * the API is unavailable.
 */
function toggleFullscreen(): void {
  try {
    if (document.fullscreenElement) {
      void document.exitFullscreen()
    } else {
      void document.documentElement.requestFullscreen?.()
    }
  } catch {
    // Fullscreen unsupported (Tizen WebView) — ignore.
  }
}

/** The resolution target for the stream picker, if one can be derived. */
function candidatesInput(media: Playable): CandidatesInput | null {
  if (media.catalog) {
    return {
      title: media.catalog.title,
      year: media.catalog.year,
      media_type: media.catalog.media_type,
      season: media.catalog.season,
      episode: media.catalog.episode,
      imdb_id: media.catalog.imdb_id,
    }
  }
  if (media.target) {
    return {
      title: media.target.title,
      year: media.target.year,
      media_type: media.target.media_type,
      season: media.target.season,
      episode: media.target.episode,
      imdb_id: media.target.imdb_id,
    }
  }
  return null
}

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
  const [audioPanelOpen, setAudioPanelOpen] = useState(false)
  const [audioTracks, setAudioTracks] = useState<AudioTrack[]>([])
  const [activeAudioIndex, setActiveAudioIndex] = useState<number | null>(null)
  // Optimistic until the stream proves otherwise; drives whether the Audio OSD
  // button is focusable (a video-only stream has no tracks to pick).
  const [hasAudioTracks, setHasAudioTracks] = useState(true)
  const [infoOpen, setInfoOpen] = useState(false)
  // Back exits through the OSD buttons now, so leaving needs an explicit
  // confirmation: it is the only way to tell a "close the panel" back from a
  // "leave playback" back.
  const [leaveConfirm, setLeaveConfirm] = useState(false)
  const leavePendingRef = useRef(false)

  // Guards the one-shot audio-track probe so `getTotalTrackInfo` is queried
  // once per source rather than on every time update.
  const audioProbedRef = useRef(false)

  // Stream switching: the active source URL drives `MediaSurface`, and the
  // picker surfaces every ranked candidate the backend returned.
  const [source, setSource] = useState(media.stream_url)
  const [startAt, setStartAt] = useState(
    media.resume?.position_ms ? media.resume.position_ms / 1000 : 0,
  )
  const [activeUrl, setActiveUrl] = useState(media.stream_url)
  const [streamsOpen, setStreamsOpen] = useState(false)
  const [streamsLoading, setStreamsLoading] = useState(false)
  const [streamCandidates, setStreamCandidates] = useState<PickableStream[]>([])

  // Playback bookkeeping kept in refs so teardown always has the latest values.
  const lastPositionRef = useRef(media.resume?.position_ms ?? 0)
  const lastDurationRef = useRef(media.resume?.duration_ms ?? 0)
  const finishedRef = useRef(false)
  const uiTickRef = useRef(0)

  const showOsd = useCallback(() => {
    setOsdVisible(true)
    setActivity((value) => value + 1)
  }, [])

  /**
   * Record a seek target immediately. The next `oncurrentplaytime` callback is
   * up to a second away, so without this a save fired right after a seek (pause
   * or exit) would persist the pre-seek position.
   */
  const rememberPosition = useCallback((seconds: number) => {
    lastPositionRef.current = Math.max(0, Math.round(seconds * 1000))
  }, [])

  const openAudioPanel = useCallback(() => {
    const tracks = surfaceRef.current?.getAudioTracks() ?? []
    setAudioTracks(tracks)
    setActiveAudioIndex((current) =>
      current != null && tracks.some((track) => track.index === current)
        ? current
        : (tracks[0]?.index ?? null),
    )
    setAudioPanelOpen(true)
    showOsd()
  }, [showOsd])

  const closeAudioPanel = useCallback(() => {
    setAudioPanelOpen(false)
    void setFocus("player-audio")
  }, [])

  const selectAudioTrack = useCallback((index: number) => {
    surfaceRef.current?.setAudioTrack(index)
    setActiveAudioIndex(index)
    setAudioPanelOpen(false)
    void setFocus("player-audio")
  }, [])

  // Fetch + rank candidate streams for the current title, then open the picker.
  const openStreams = useCallback(() => {
    setStreamsOpen(true)
    setStreamsLoading(true)
    setStreamCandidates([])
    showOsd()

    const input = candidatesInput(media)
    if (!input) {
      setStreamsLoading(false)
      return
    }

    void (async () => {
      try {
        const candidates = await fetchStreamCandidates(input)
        let rows: PickableStream[]
        try {
          const raw: RawStream[] = candidates.map((candidate) => ({
            name: candidate.name ?? undefined,
            title: candidate.description ?? candidate.name ?? undefined,
            description: candidate.description ?? undefined,
            url: candidate.url,
            addonName: candidate.via,
          }))
          const ranked = await rankStreams(raw)
          rows = [...ranked.picker.all]
            .sort((a, b) => b.score - a.score)
            .map(pickableFromScored)
        } catch {
          // WASM unavailable — still present the candidates unranked.
          rows = candidates.map(pickableFromCandidate)
        }
        setStreamCandidates(rows)
      } catch {
        setStreamCandidates([])
      } finally {
        setStreamsLoading(false)
      }
    })()
  }, [media, showOsd])

  const closeStreams = useCallback(() => {
    setStreamsOpen(false)
    void setFocus("player-streams")
  }, [])

  // Switch the active source in place, resuming at the current position. The
  // `MediaSurface` effect re-runs on `src`/`startPosition` change and performs
  // the full open -> prepare -> seek -> play lifecycle.
  const selectStream = useCallback(
    (stream: PickableStream) => {
      if (!stream.url || stream.url === activeUrl) {
        setStreamsOpen(false)
        void setFocus("player-streams")
        return
      }
      const current = surfaceRef.current?.getCurrentTime() ?? 0
      lastPositionRef.current = current * 1000
      finishedRef.current = false
      setError(null)
      setBuffering(true)
      setPlaying(true)
      setStartAt(current)
      setActiveUrl(stream.url)
      setSource(stream.url)
      setStreamsOpen(false)
      void setFocus("player-streams")
    },
    [activeUrl],
  )

  const openInfo = useCallback(() => {
    setInfoOpen(true)
    showOsd()
  }, [showOsd])

  const closeInfo = useCallback(() => {
    setInfoOpen(false)
    void setFocus("player-info-button")
  }, [])

  // Leaving playback is explicit: the OSD **Back** button and the remote's
  // **Stop** key both route here. A confirmed leave saves progress, stops the
  // stream, and hands control back to the room.
  const requestLeave = useCallback(() => {
    if (leavePendingRef.current) return
    leavePendingRef.current = true
    setLeaveConfirm(true)
    showOsd()
  }, [showOsd])

  const cancelLeave = useCallback(() => {
    leavePendingRef.current = false
    setLeaveConfirm(false)
    void setFocus("player-back")
  }, [])

  const confirmLeave = useCallback(() => {
    leavePendingRef.current = false
    setLeaveConfirm(false)
    onBack()
  }, [onBack])

  // Back closes the innermost open overlay, otherwise it is a no-op: leaving the
  // stream requires the explicit Back button / Stop key + confirmation, so a
  // stray back press never drops the viewer out of playback.
  useBackKey(() => {
    if (leaveConfirm) {
      cancelLeave()
      return
    }
    if (audioPanelOpen) {
      closeAudioPanel()
      return
    }
    if (streamsOpen) {
      closeStreams()
      return
    }
    if (infoOpen) {
      closeInfo()
      return
    }
    showOsd()
  })

  // Hardware INFO key toggles the stream-diagnostics overlay.
  useInfoKey(() => {
    setInfoOpen((open) => !open)
    showOsd()
  })

  const persist = useCallback(
    (completed: boolean) => {
      const position = Math.max(0, Math.round(lastPositionRef.current))
      const durationMs = Math.round(lastDurationRef.current)
      if (!completed && position <= 0) return

      const mediaId = media.media_id
      if (mediaId != null) {
        void savePlaybackProgress({
          media_id: mediaId,
          position_ms: position,
          duration_ms: durationMs > 0 ? durationMs : null,
          completed,
        })
        return
      }

      // Catalog items (no local row) persist via their IMDb-id target.
      if (media.catalog) {
        void saveCatalogProgress(
          media.catalog,
          position,
          durationMs > 0 ? durationMs : null,
          completed,
        )
      }
    },
    [media.media_id, media.catalog],
  )

  // Fire-and-forget tracker scrobble, only for catalog items (which carry an IMDb
  // id). Library items have no IMDb id yet, so they are skipped.
  const scrobble = useCallback(
    (action: "start" | "pause" | "stop", completed = false) => {
      const target = media.catalog
      if (!target) return
      const position = Math.max(0, Math.round(lastPositionRef.current))
      const durationMs = Math.round(lastDurationRef.current)
      void trackingScrobble({
        action,
        imdb_id: target.imdb_id,
        media_type: target.media_type,
        season: target.season,
        episode: target.episode,
        position_ms: position,
        duration_ms: durationMs > 0 ? durationMs : null,
        completed,
      })
    },
    [media.catalog],
  )

  // Throttled save while playing, plus an immediate save on unmount/exit.
  useEffect(() => {
    const id = window.setInterval(() => {
      if (!finishedRef.current) persist(false)
    }, PROGRESS_SAVE_INTERVAL)
    return () => {
      window.clearInterval(id)
      if (!finishedRef.current) {
        persist(false)
        scrobble("stop", false)
      }
    }
  }, [persist, scrobble])

  // Watchdog: a stream that buffers without the playhead advancing must surface
  // the error/retry surface rather than spin forever (slow/uncached torrent).
  const lastAdvanceRef = useRef(0)
  useEffect(() => {
    lastAdvanceRef.current = performance.now()
  }, [time])
  useEffect(() => {
    if (!buffering || error || !playing) return
    lastAdvanceRef.current = performance.now()
    const id = window.setInterval(() => {
      if (performance.now() - lastAdvanceRef.current > BUFFER_STALL_MS) {
        setBuffering(false)
        setError("Playback stalled")
      }
    }, 1000)
    return () => window.clearInterval(id)
  }, [buffering, error, playing])

  // Re-probe audio availability whenever the source changes.
  useEffect(() => {
    audioProbedRef.current = false
  }, [source])

  // Scrobble the playback start once per source.
  useEffect(() => {
    if (media.catalog) scrobble("start", false)
  }, [media.catalog, media.key, scrobble])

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
      // Persist immediately on pause so exiting right after pausing does not
      // lose the seconds since the last throttled save.
      persist(false)
      scrobble("pause", false)
    } else {
      void surface.play()
      setPlaying(true)
      scrobble("start", false)
    }
    showOsd()
  }, [playing, persist, showOsd, scrobble])

  const seekBy = useCallback(
    (delta: number) => {
      const surface = surfaceRef.current
      if (surface) {
        rememberPosition(surface.getCurrentTime() + delta)
        surface.seekBy(delta)
      }
      showOsd()
    },
    [rememberPosition, showOsd],
  )

  // Hardware media/colour keys. Actions mirror Harbor's hotkey defaults, mapped
  // onto the Tizen remote's dedicated keys: play-pause, stop → leave playback,
  // seek ±10s, and colour shortcuts for the stream switcher / tracks / stats.
  useMediaKeys({
    playPause: togglePlay,
    stop: requestLeave,
    rewind: () => seekBy(-MEDIA_SEEK_STEP_SECONDS),
    fastForward: () => seekBy(MEDIA_SEEK_STEP_SECONDS),
    red: openStreams,
    green: openAudioPanel,
    yellow: openInfo,
    blue: toggleFullscreen,
  })

  // Phone remote: apply playback commands from the companion page.
  useEffect(() => {
    return subscribeRemoteCommands((command) => {
      switch (command.action) {
        case "play":
          void surfaceRef.current?.play()
          setPlaying(true)
          showOsd()
          return true
        case "pause":
          surfaceRef.current?.pause()
          setPlaying(false)
          persist(false)
          showOsd()
          return true
        case "toggle":
          togglePlay()
          return true
        case "seek":
          surfaceRef.current?.seek(command.positionSec)
          rememberPosition(command.positionSec)
          showOsd()
          return true
        default:
          return false
      }
    })
  }, [persist, rememberPosition, showOsd, togglePlay])

  // Publish now-playing state so the phone shows title and progress.
  useEffect(() => {
    publishSnapshot({
      proto: REMOTE_PROTO,
      idle: false,
      mediaTitle: media.title,
      positionSec: time,
      durationSec: duration,
      playing,
      updatedAt: Date.now(),
    })
  }, [time, duration, playing, media.title])

  // Leaving the player tells the phone nothing is playing.
  useEffect(() => () => publishSnapshot(idleSnapshot()), [])

  const handleTimeUpdate = useCallback((next: number, total: number) => {
    lastPositionRef.current = next * 1000
    if (total > 0) lastDurationRef.current = total * 1000
    // The playhead has moved, so track info is now queryable: learn once whether
    // this stream exposes audio, so the OSD can disable an otherwise dead
    // Audio button.
    if (!audioProbedRef.current && next > 0) {
      audioProbedRef.current = true
      setHasAudioTracks((surfaceRef.current?.getAudioTracks() ?? []).length > 0)
    }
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
    scrobble("stop", true)
    onBack()
  }, [persist, scrobble, onBack])

  const retry = useCallback(() => {
    finishedRef.current = false
    setError(null)
    setBuffering(true)
    setAttempt((value) => value + 1)
  }, [])

  // Route initial / post-error focus to the primary transport control (Harbor's
  // Play/Pause autofocus) so the D-pad has a sensible default access point.
  useEffect(() => {
    void setFocus(error ? "player-retry" : "player-playpause")
  }, [error, attempt])

  // Three nav rows: scrub (Left/Right seek) on top, the transport row
  // (Rewind / Play-Pause / Forward), then the rail (Back / Streams / Audio /
  // Info). Up/Down walk the rows so every control stays reachable.
  useScopeLayout(
    "root",
    error
      ? { mode: "row" }
      : {
          mode: "grid",
          rows: [
            ["", "player-seek", ""],
            ["player-rewind", "player-playpause", "player-forward"],
            ["player-back", "player-streams", "player-audio", "player-info-button"],
          ],
        },
  )

  return (
    <div className="player">
      <MediaSurface
        key={attempt}
        ref={surfaceRef}
        src={source}
        startPosition={startAt}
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
        <PlayerError message={error} onRetry={retry} onBack={requestLeave} />
      ) : (
        <PlayerOsd
          title={media.title}
          playing={playing}
          time={time}
          duration={duration}
          visible={osdVisible}
          hasAudioTracks={hasAudioTracks}
          onTogglePlay={togglePlay}
          onSeekBy={seekBy}
          onShowOsd={showOsd}
          onOpenStreams={openStreams}
          onOpenAudio={openAudioPanel}
          onOpenInfo={openInfo}
          onBack={requestLeave}
        />
      )}

      {audioPanelOpen && (
        <AudioTracksPanel
          tracks={audioTracks}
          activeIndex={activeAudioIndex}
          onSelect={selectAudioTrack}
          onClose={closeAudioPanel}
        />
      )}

      {streamsOpen && (
        <StreamPicker
          streams={streamCandidates}
          activeUrl={activeUrl}
          loading={streamsLoading}
          onSelect={selectStream}
          onClose={closeStreams}
        />
      )}

      {infoOpen && <PlayerInfoOverlay media={media} onClose={closeInfo} />}

      {leaveConfirm && (
        <ExitDialog
          title="Leave this stream?"
          message="Your playback progress is saved automatically."
          confirmLabel="Leave"
          cancelLabel="Keep watching"
          onCancel={cancelLeave}
          onConfirm={confirmLeave}
        />
      )}
    </div>
  )
}

interface PlayerOsdProps {
  title: string
  playing: boolean
  time: number
  duration: number
  visible: boolean
  hasAudioTracks: boolean
  onTogglePlay: () => void
  onSeekBy: (delta: number) => void
  onShowOsd: () => void
  onOpenStreams: () => void
  onOpenAudio: () => void
  onOpenInfo: () => void
  onBack: () => void
}

/**
 * On-screen controls. Rendered only while playback is healthy so its
 * `useFocusable` hooks always attach to a live DOM node on mount (the core
 * warns loudly when a focusable is registered without one).
 *
 * Layout mirrors the Harbor big-picture player: a transport row whose primary
 * control is Play/Pause (autofocus), flanked by ±10s seek, above a rail of
 * chips (Back / Streams / Audio / Info). Play/Pause is the default access point
 * the D-pad lands on when the OSD appears.
 */
function PlayerOsd({
  title,
  playing,
  time,
  duration,
  visible,
  hasAudioTracks,
  onTogglePlay,
  onSeekBy,
  onShowOsd,
  onOpenStreams,
  onOpenAudio,
  onOpenInfo,
  onBack,
}: PlayerOsdProps) {
  const seekControls = {
    onFocus: onShowOsd,
    onArrowPress: (direction: string) => {
      if (direction === "left") {
        onSeekBy(-SEEK_STEP_SECONDS)
        return false
      }
      if (direction === "right") {
        onSeekBy(SEEK_STEP_SECONDS)
        return false
      }
      return true
    },
  }

  const { ref: seekRef, focused: seekFocused } = useFocusable({
    focusKey: "player-seek",
    ...seekControls,
  })

  // Play/Pause is the primary: it autofocuses whenever the OSD appears.
  const { ref: playPauseRef, focused: playPauseFocused } = useFocusable({
    focusKey: "player-playpause",
    onEnterPress: () => onTogglePlay(),
    onFocus: onShowOsd,
  })

  const { ref: rewindRef, focused: rewindFocused } = useFocusable({
    focusKey: "player-rewind",
    onEnterPress: () => onSeekBy(-MEDIA_SEEK_STEP_SECONDS),
    onFocus: onShowOsd,
  })

  const { ref: forwardRef, focused: forwardFocused } = useFocusable({
    focusKey: "player-forward",
    onEnterPress: () => onSeekBy(MEDIA_SEEK_STEP_SECONDS),
    onFocus: onShowOsd,
  })

  const { ref: backRef, focused: backFocused } = useFocusable({
    focusKey: "player-back",
    onEnterPress: () => onBack(),
    onFocus: onShowOsd,
  })

  const { ref: streamsRef, focused: streamsFocused } = useFocusable({
    focusKey: "player-streams",
    onEnterPress: () => onOpenStreams(),
    onFocus: onShowOsd,
  })

  const { ref: infoRef, focused: infoFocused } = useFocusable({
    focusKey: "player-info-button",
    onEnterPress: () => onOpenInfo(),
    onFocus: onShowOsd,
  })

  const { ref: audioRef, focused: audioFocused } = useFocusable({
    focusKey: "player-audio",
    onEnterPress: () => onOpenAudio(),
    onFocus: onShowOsd,
    // A stream with no audio tracks has nothing to pick; keep the button out of
    // the D-pad order so it is not a dead end.
    focusable: hasAudioTracks,
  })

  const progressRatio = duration > 0 ? Math.min(1, Math.max(0, time / duration)) : 0
  const elapsed = formatDuration(time * 1000)
  const remaining =
    duration > 0
      ? `-${formatDuration(Math.max(0, (duration - time) * 1000))}`
      : formatDuration(duration * 1000)

  return (
    <div className={`player__osd${visible ? " player__osd--visible" : ""}`}>
      <div className="player__identity">
        <span className="player__title">{title}</span>
        <span className="player__time">
          {elapsed} / {formatDuration(duration * 1000)}
        </span>
      </div>

      <div className="player__controls">
        <div className="player__scrub-row">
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
        </div>

        <div className="player__transport">
          <button
            ref={rewindRef}
            type="button"
            data-focused={rewindFocused}
            className="player__round tv-focusable"
            aria-label={`Back ${MEDIA_SEEK_STEP_SECONDS} seconds`}
            onClick={() => onSeekBy(-MEDIA_SEEK_STEP_SECONDS)}
          >
            <span aria-hidden="true">⏪</span>
            <span className="player__round-step">{MEDIA_SEEK_STEP_SECONDS}</span>
          </button>

          <button
            ref={playPauseRef}
            type="button"
            data-focused={playPauseFocused}
            className="player__round player__round--primary tv-focusable"
            aria-label={playing ? "Pause" : "Play"}
            onClick={onTogglePlay}
          >
            <span aria-hidden="true">{playing ? "⏸" : "▶"}</span>
          </button>

          <button
            ref={forwardRef}
            type="button"
            data-focused={forwardFocused}
            className="player__round tv-focusable"
            aria-label={`Forward ${MEDIA_SEEK_STEP_SECONDS} seconds`}
            onClick={() => onSeekBy(MEDIA_SEEK_STEP_SECONDS)}
          >
            <span aria-hidden="true">⏩</span>
            <span className="player__round-step">{MEDIA_SEEK_STEP_SECONDS}</span>
          </button>
        </div>

        <div className="player__rail">
          <button
            ref={backRef}
            type="button"
            data-focused={backFocused}
            className="player__chip tv-focusable"
            onClick={onBack}
          >
            <span aria-hidden="true">←</span> Back
          </button>

          <button
            ref={streamsRef}
            type="button"
            data-focused={streamsFocused}
            className="player__chip tv-focusable"
            onClick={onOpenStreams}
          >
            Streams
          </button>

          <button
            ref={audioRef}
            type="button"
            data-focused={audioFocused}
            data-disabled={!hasAudioTracks}
            className="player__chip tv-focusable"
            aria-disabled={!hasAudioTracks}
            onClick={() => hasAudioTracks && onOpenAudio()}
          >
            Audio
          </button>

          <button
            ref={infoRef}
            type="button"
            data-focused={infoFocused}
            className="player__chip tv-focusable"
            onClick={onOpenInfo}
          >
            Info
          </button>
        </div>
      </div>
    </div>
  )
}

interface PlayerErrorProps {
  message: string
  onRetry: () => void
  onBack: () => void
}

/**
 * Error actions. Kept separate so `retryRef` / `errorBackRef` are only
 * registered once their buttons actually exist.
 */
function PlayerError({ message, onRetry, onBack }: PlayerErrorProps) {
  const { ref: retryRef, focused: retryFocused } = useFocusable({
    focusKey: "player-retry",
    onEnterPress: () => onRetry(),
  })

  const { ref: errorBackRef, focused: errorBackFocused } = useFocusable({
    focusKey: "player-error-back",
    onEnterPress: () => onBack(),
  })

  return (
    <div className="player__error" role="alert">
      <p className="player__error-title">Unable to play this title</p>
      <p className="player__error-message">{message}</p>
      <div className="player__error-actions">
        <button
          ref={retryRef}
          type="button"
          data-focused={retryFocused}
          className="player__btn tv-focusable"
          onClick={onRetry}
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
  )
}
