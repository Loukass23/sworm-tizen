import { useCallback, useEffect, useRef, useState } from "react"
import { setFocus, useBackKey, useFocusable, useInfoKey, useMediaKeys, useScopeLayout } from "@/lib/navigation"
import {
  fetchStreamCandidates,
  saveCatalogProgress,
  savePlaybackProgress,
  simklScrobble,
  type CandidatesInput,
  type Playable,
} from "@/lib/api"
import { rankStreams, type RawStream } from "@/lib/streamScore"
import { formatDuration } from "@/lib/theme"
import { MediaSurface, type AudioTrack, type MediaSurfaceHandle } from "./MediaSurface"
import { AudioTracksPanel } from "./AudioTracksPanel"
import { PlayerInfoOverlay } from "./PlayerInfoOverlay"
import { StreamPicker } from "./StreamPicker"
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
  const [infoOpen, setInfoOpen] = useState(false)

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

  // Back closes an open overlay before leaving playback.
  useBackKey(() => {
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
    onBack()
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

  // Fire-and-forget Simkl scrobble, only for catalog items (which carry an IMDb
  // id). Library items have no IMDb id yet, so they are skipped.
  const scrobble = useCallback(
    (action: "start" | "pause" | "stop", completed = false) => {
      const target = media.catalog
      if (!target) return
      const position = Math.max(0, Math.round(lastPositionRef.current))
      const durationMs = Math.round(lastDurationRef.current)
      void simklScrobble({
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
      scrobble("pause", false)
    } else {
      void surface.play()
      setPlaying(true)
      scrobble("start", false)
    }
    showOsd()
  }, [playing, showOsd, scrobble])

  const seekBy = useCallback(
    (delta: number) => {
      surfaceRef.current?.seekBy(delta)
      showOsd()
    },
    [showOsd],
  )

  // Hardware media/colour keys. Actions mirror Harbor's hotkey defaults, mapped
  // onto the Tizen remote's dedicated keys: play-pause, stop → exit, seek ±10s,
  // and colour shortcuts for the stream switcher / tracks / stats (info) panels.
  useMediaKeys({
    playPause: togglePlay,
    stop: onBack,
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
          showOsd()
          return true
        case "toggle":
          togglePlay()
          return true
        case "seek":
          surfaceRef.current?.seek(command.positionSec)
          showOsd()
          return true
        default:
          return false
      }
    })
  }, [showOsd, togglePlay])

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

  // Route initial / post-error focus.
  useEffect(() => {
    void setFocus(error ? "player-retry" : "player-seek")
  }, [error, attempt])

  // Two nav rows: the scrub bar (Left/Right seek) on top, the button row
  // (Back / Play-Pause / Streams / Info / Audio) below. Up/Down connect them, so
  // every control stays reachable while the scrub owns Left/Right for seeking.
  useScopeLayout(
    "root",
    error
      ? { mode: "row" }
      : {
          mode: "grid",
          rows: [
            ["player-seek"],
            [
              "player-back",
              "player-playpause",
              "player-streams",
              "player-info-button",
              "player-audio",
            ],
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
        <PlayerError message={error} onRetry={retry} onBack={onBack} />
      ) : (
        <PlayerOsd
          title={media.title}
          playing={playing}
          time={time}
          duration={duration}
          visible={osdVisible}
          onTogglePlay={togglePlay}
          onSeekBy={seekBy}
          onShowOsd={showOsd}
          onOpenStreams={openStreams}
          onOpenAudio={openAudioPanel}
          onOpenInfo={openInfo}
          onBack={onBack}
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
    </div>
  )
}

interface PlayerOsdProps {
  title: string
  playing: boolean
  time: number
  duration: number
  visible: boolean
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
 */
function PlayerOsd({
  title,
  playing,
  time,
  duration,
  visible,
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
    onEnterPress: () => onTogglePlay(),
    ...seekControls,
  })

  const { ref: playPauseRef, focused: playPauseFocused } = useFocusable({
    focusKey: "player-playpause",
    onEnterPress: () => onTogglePlay(),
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
  })

  const progressRatio = duration > 0 ? Math.min(1, Math.max(0, time / duration)) : 0
  const elapsed = formatDuration(time * 1000)
  const remaining =
    duration > 0 ? `-${formatDuration(Math.max(0, (duration - time) * 1000))}` : formatDuration(duration * 1000)

  return (
    <div className={`player__osd${visible ? " player__osd--visible" : ""}`}>
      <div className="player__osd-top">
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

        <div className="player__buttons">
          <button
            ref={backRef}
            type="button"
            data-focused={backFocused}
            className="player__btn tv-focusable"
            onClick={onBack}
          >
            Back
          </button>

          <button
            ref={playPauseRef}
            type="button"
            data-focused={playPauseFocused}
            className="player__btn tv-focusable"
            onClick={onTogglePlay}
          >
            {playing ? "Pause" : "Play"}
          </button>

          <button
            ref={streamsRef}
            type="button"
            data-focused={streamsFocused}
            className="player__btn tv-focusable"
            onClick={onOpenStreams}
          >
            Streams
          </button>

          <button
            ref={infoRef}
            type="button"
            data-focused={infoFocused}
            className="player__btn tv-focusable"
            onClick={onOpenInfo}
          >
            Info
          </button>

          <button
            ref={audioRef}
            type="button"
            data-focused={audioFocused}
            className="player__btn tv-focusable"
            onClick={onOpenAudio}
          >
            Audio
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
