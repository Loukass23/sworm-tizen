import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from "react"
import { toAbsoluteUrl } from "@/lib/api"
import { reportClientError } from "@/lib/reportError"
import { readAudioTracks, type AudioTrack } from "./audioTracks"

export type PlayerPlaybackState = "none" | "idle" | "ready" | "playing" | "paused"

export interface MediaSurfaceHandle {
  play: () => Promise<void>
  pause: () => void
  seek: (seconds: number) => void
  /** Relative seek, mapped to `jumpForward` / `jumpBackward` on Tizen. */
  seekBy: (deltaSeconds: number) => void
  setSource: (url: string) => void
  getCurrentTime: () => number
  getDuration: () => number
  getState: () => PlayerPlaybackState
  /** Audio tracks available on the current source (empty outside Tizen). */
  getAudioTracks: () => AudioTrack[]
  /** Switch the active audio track by native index. */
  setAudioTrack: (index: number) => void
}

export interface MediaSurfaceProps {
  src: string
  /** Resume position (seconds) applied after prepare, before play. */
  startPosition?: number
  onTimeUpdate?: (time: number, duration: number) => void
  onPlayStateChange?: (playing: boolean) => void
  onBufferingChange?: (buffering: boolean) => void
  onEnded?: () => void
  onError?: (message: string) => void
}

const IS_TIZEN = typeof window !== "undefined" && !!window.webapis?.avplay

/** Bound the native `prepareAsync` handshake so a hung open still fails over. */
const PREPARE_TIMEOUT_MS = 15_000

/** Bound AVPlay's own buffering wait so a stalled buffer surfaces as an error. */
const AVPLAY_BUFFER_TIMEOUT_MS = 30_000

function avplay(): WebApisAvPlay | undefined {
  return window.webapis?.avplay
}

/**
 * jsdom does not implement `HTMLMediaElement.play()`, and a checked attribute
 * is not guaranteed to return a Promise on every real engine either. Normalise
 * both cases into a resolved promise so the imperative handle is total.
 */
function safePlay(video: HTMLVideoElement): Promise<void> {
  try {
    return Promise.resolve(video.play())
  } catch {
    return Promise.resolve()
  }
}

interface SurfaceCallbacks {
  onTimeUpdate?: (time: number, duration: number) => void
  onPlayStateChange?: (playing: boolean) => void
  onBufferingChange?: (buffering: boolean) => void
  onEnded?: () => void
  onError?: (message: string) => void
}

/**
 * Decoupled render surface.
 *
 * Browser: owns an HTML5 `<video>`. Tizen: swaps in Samsung's native
 * `<object type="application/avplayer">` driven through `webapis.avplay`.
 *
 * Native contract (Phase 3):
 *  * Lifecycle is strictly `open -> setDisplayRect -> setListener -> prepare`
 *    (async) `-> seekTo(resume) -> play`.
 *  * Time/state/buffering/completion/error all arrive through native callbacks;
 *    there is no polling loop.
 *  * Teardown always `stop()` + `close()` to release the decoder/audio thread.
 *
 * The callbacks are held in a ref so the native effect only re-runs when the
 * source (or resume position) actually changes — never on a parent re-render.
 */
export const MediaSurface = forwardRef<MediaSurfaceHandle, MediaSurfaceProps>(
  function MediaSurface(
    {
      src,
      startPosition = 0,
      onTimeUpdate,
      onPlayStateChange,
      onBufferingChange,
      onEnded,
      onError,
    },
    ref,
  ) {
    const videoRef = useRef<HTMLVideoElement>(null)
    // `fallback` drives the render (AVPlay plane vs HTML5 `<video>`); the ref
    // mirrors it for the stable imperative handle, which cannot observe state.
    const [fallback, setFallback] = useState(false)
    const fallbackRef = useRef(false)

    const callbacksRef = useRef<SurfaceCallbacks>({})
    useEffect(() => {
      callbacksRef.current = {
        onTimeUpdate,
        onPlayStateChange,
        onBufferingChange,
        onEnded,
        onError,
      }
    })

    // --- Native (Tizen AVPlay) engine -------------------------------------
    useEffect(() => {
      if (!IS_TIZEN) return
      const player = avplay()
      const outlet = document.getElementById("av-player")
      if (!player || !outlet) return

      let disposed = false
      let prepareTimeout: number | undefined
      const clearPrepareTimeout = () => {
        if (prepareTimeout !== undefined) {
          window.clearTimeout(prepareTimeout)
          prepareTimeout = undefined
        }
      }

      // Every new source (re)attempts the native engine first; only a runtime
      // failure falls through to the HTML5 `<video>` plane below.
      fallbackRef.current = false
      setFallback(false)
      outlet.dataset.active = "true"

      /** Tear AVPlay down and surface the failure to the OSD. */
      const showError = (stage: string, error: unknown) => {
        if (disposed) return
        console.error(`[avplay] ${stage} failed`, error)
        reportClientError("avplay", `${stage}: ${String(error)}`)
        callbacksRef.current.onError?.(`Playback failed (${stage})`)
      }

      /**
       * Runtime decode/prepare failure. The first failure tears AVPlay down and
       * retries through the HTML5 `<video>` element; only once that path is
       * active does the failure reach the OSD.
       */
      const fail = (stage: string, error: unknown) => {
        if (disposed) return
        if (fallbackRef.current) {
          showError(stage, error)
          return
        }
        console.error(`[avplay] ${stage} failed; falling back to HTML5 video`, error)
        reportClientError("avplay", `${stage} -> html5 fallback: ${String(error)}`)
        clearPrepareTimeout()
        try {
          player.setListener({})
        } catch {
          // ignore
        }
        try {
          player.stop()
        } catch {
          // ignore
        }
        try {
          player.close()
        } catch {
          // ignore
        }
        outlet.dataset.active = "false"
        callbacksRef.current.onBufferingChange?.(false)
        fallbackRef.current = true
        setFallback(true)
      }

      const startPlayback = () => {
        if (disposed) return
        try {
          player.play()
          callbacksRef.current.onPlayStateChange?.(true)
        } catch (error) {
          fail("play", error)
        }
      }

      try {
        // Defensive teardown: the AVPlay singleton can still be holding the
        // previous session (rapid source switch, hot reload, or a remount that
        // raced the old cleanup). Force it idle before opening the new source
        // so a stale decoder/URL can never be resumed.
        try {
          const state = mapTizenState(player, player.getState())
          if (state !== "none" && state !== "idle") {
            try {
              player.stop()
            } catch {
              // ignore
            }
            try {
              player.close()
            } catch {
              // ignore
            }
          }
        } catch {
          // getState() is unavailable before the first open — nothing to reset.
        }

        const url = toAbsoluteUrl(src)
        player.open(url)

        const rect = outlet.getBoundingClientRect()
        player.setDisplayRect(
          0,
          0,
          Math.round(rect.width) || window.innerWidth,
          Math.round(rect.height) || window.innerHeight,
        )
        if (typeof player.setDisplayMethod === "function") {
          player.setDisplayMethod("PLAYER_DISPLAY_MODE_LETTER_BOX")
        }
        // Bound AVPlay's own buffering wait so a slow/uncached torrent can never
        // leave the spinner running forever.
        if (typeof player.setTimeoutForBuffering === "function") {
          try {
            player.setTimeoutForBuffering(AVPLAY_BUFFER_TIMEOUT_MS)
          } catch {
            // ignore
          }
        }

        // Listeners must be attached before prepare so no lifecycle event is lost.
        player.setListener({
          onbufferingstart: () => !disposed && callbacksRef.current.onBufferingChange?.(true),
          onbufferingprogress: () => !disposed && callbacksRef.current.onBufferingChange?.(true),
          onbufferingcomplete: () => !disposed && callbacksRef.current.onBufferingChange?.(false),
          oncurrentplaytime: (currentMs) => {
            if (disposed) return
            let totalMs = 0
            try {
              totalMs = player.getDuration()
            } catch {
              // Duration unavailable until ready.
            }
            callbacksRef.current.onTimeUpdate?.(currentMs / 1000, totalMs / 1000)
          },
          onstreamcompleted: () => {
            if (disposed) return
            callbacksRef.current.onPlayStateChange?.(false)
            callbacksRef.current.onEnded?.()
          },
          onerror: (errorType) => {
            clearPrepareTimeout()
            fail("native", errorType)
          },
        })

        const onPrepared = () => {
          clearPrepareTimeout()
          if (disposed) return
          let durationMs = 0
          try {
            durationMs = player.getDuration()
          } catch {
            // ignore
          }
          const resumeMs = Math.max(0, Math.round(startPosition * 1000))
          const canResume = resumeMs > 1000 && (durationMs <= 0 || resumeMs < durationMs - 1000)

          if (canResume) {
            player.seekTo(resumeMs, startPlayback, startPlayback)
          } else {
            startPlayback()
          }
        }

        if (typeof player.prepareAsync === "function") {
          // Guard the async handshake: if neither callback ever fires, fail over
          // instead of hanging on the spinner indefinitely.
          prepareTimeout = window.setTimeout(
            () => fail("prepare-timeout", `no response in ${PREPARE_TIMEOUT_MS}ms`),
            PREPARE_TIMEOUT_MS,
          )
          player.prepareAsync(onPrepared, (error) => {
            clearPrepareTimeout()
            fail("prepare", error)
          })
        } else {
          player.prepare()
          onPrepared()
        }
      } catch (error) {
        fail("open", error)
      }

      return () => {
        disposed = true
        clearPrepareTimeout()
        try {
          player.setListener({})
        } catch {
          // ignore
        }
        try {
          player.stop()
        } catch {
          // ignore
        }
        try {
          player.close()
        } catch {
          // ignore
        }
        // Hide the shared video plane; the object itself stays mounted.
        outlet.dataset.active = "false"
      }
    }, [src, startPosition])

    // The AVPlay singleton is authoritative only until we fall back; after that
    // every transport command must target the HTML5 `<video>` element instead.
    const nativePlayer = useCallback(
      () => (IS_TIZEN && !fallbackRef.current ? avplay() : undefined),
      [],
    )

    // --- Imperative handle (engine-agnostic) ------------------------------
    useImperativeHandle(
      ref,
      () => ({
        play: () => {
          const player = nativePlayer()
          if (player) {
            try {
              player.play()
            } catch {
              // ignore
            }
            return Promise.resolve()
          }
          const video = videoRef.current
          if (video) return safePlay(video)
          return Promise.resolve()
        },
        pause: () => {
          const player = nativePlayer()
          if (player) {
            try {
              player.pause()
            } catch {
              // ignore
            }
            return
          }
          videoRef.current?.pause()
        },
        seek: (seconds) => {
          const clamped = Math.max(0, seconds)
          const player = nativePlayer()
          if (player) {
            try {
              player.seekTo(Math.round(clamped * 1000))
            } catch {
              // ignore
            }
            return
          }
          if (videoRef.current) videoRef.current.currentTime = clamped
        },
        seekBy: (deltaSeconds) => {
          const player = nativePlayer()
          if (player) {
            try {
              const offsetMs = Math.abs(Math.round(deltaSeconds * 1000))
              if (deltaSeconds >= 0 && typeof player.jumpForward === "function") {
                player.jumpForward(offsetMs)
              } else if (deltaSeconds < 0 && typeof player.jumpBackward === "function") {
                player.jumpBackward(offsetMs)
              } else {
                player.seekTo(Math.max(0, player.getCurrentTime() + deltaSeconds * 1000))
              }
            } catch {
              // ignore
            }
            return
          }
          const video = videoRef.current
          if (video) {
            video.currentTime = Math.max(0, video.currentTime + deltaSeconds)
          }
        },
        setSource: (url) => {
          const player = nativePlayer()
          if (player) {
            try {
              player.open(toAbsoluteUrl(url))
              player.prepare()
            } catch {
              // ignore
            }
            return
          }
          const video = videoRef.current
          if (video) {
            video.src = toAbsoluteUrl(url)
            video.load()
          }
        },
        getCurrentTime: () => {
          const player = nativePlayer()
          if (player) {
            try {
              return player.getCurrentTime() / 1000
            } catch {
              return 0
            }
          }
          return videoRef.current?.currentTime ?? 0
        },
        getDuration: () => {
          const player = nativePlayer()
          if (player) {
            try {
              return player.getDuration() / 1000
            } catch {
              return 0
            }
          }
          return videoRef.current?.duration ?? 0
        },
        getState: () => {
          const player = nativePlayer()
          if (player) {
            try {
              return mapTizenState(player, player.getState())
            } catch {
              return "none"
            }
          }
          const video = videoRef.current
          if (!video) return "none"
          return video.paused ? "paused" : "playing"
        },
        getAudioTracks: () => {
          const player = nativePlayer()
          if (!player) return []
          try {
            // `getTotalTrackInfo` is only legal in READY/PLAYING/PAUSED; calling
            // it from IDLE/NONE throws, so gate on the mapped state first.
            const state = mapTizenState(player, player.getState())
            if (state !== "ready" && state !== "playing" && state !== "paused") return []
            return readAudioTracks(player.getTotalTrackInfo())
          } catch {
            return []
          }
        },
        setAudioTrack: (index) => {
          const player = nativePlayer()
          if (!player) return
          try {
            // `setSelectTrack` is legal only in READY/PLAYING/PAUSED (READY for
            // Smooth Streaming); calling it from IDLE/NONE throws or silently
            // does nothing. Gate on the current state so a switch attempted too
            // early is reported instead of swallowed.
            const state = mapTizenState(player, player.getState())
            if (state !== "ready" && state !== "playing" && state !== "paused") {
              reportClientError("avplay-audio", `setSelectTrack(${index}) ignored in state ${state}`)
              return
            }
            player.setSelectTrack("AUDIO", index)
            // Confirm the switch actually took, so a silent no-op surfaces in the
            // backend log rather than reading as "multi audio not working".
            const current = readAudioTracks(player.getTotalTrackInfo()).find(
              (track) => track.index === index,
            )
            reportClientError(
              "avplay-audio",
              `select ${index} on state ${state}` +
                (current ? ` (${current.label}${current.codec ? ` / ${current.codec}` : ""})` : ""),
            )
          } catch (error) {
            reportClientError("avplay-audio", `setSelectTrack(${index}) failed: ${String(error)}`)
          }
        },
      }),
      [nativePlayer],
    )

    if (IS_TIZEN && !fallback) {
      // The actual `<object>` is the app-lifetime `AvPlayOutlet`; this component
      // only drives the global AVPlay API — unless AVPlay failed to decode the
      // source, in which case the HTML5 `<video>` plane below takes over.
      return null
    }

    return (
      <video
        ref={videoRef}
        className="media-surface"
        src={toAbsoluteUrl(src)}
        autoPlay
        playsInline
        onLoadedMetadata={(event) => {
          if (startPosition > 0) event.currentTarget.currentTime = startPosition
        }}
        onTimeUpdate={(event) =>
          onTimeUpdate?.(event.currentTarget.currentTime, event.currentTarget.duration)
        }
        onWaiting={() => onBufferingChange?.(true)}
        onPlaying={() => {
          onBufferingChange?.(false)
          onPlayStateChange?.(true)
        }}
        onCanPlay={() => onBufferingChange?.(false)}
        onPlay={() => onPlayStateChange?.(true)}
        onPause={() => onPlayStateChange?.(false)}
        onEnded={onEnded}
        onError={() => onError?.("Playback failed (video element)")}
      />
    )
  },
)

function mapTizenState(player: WebApisAvPlay, state: string): PlayerPlaybackState {
  if (state === player.PLAYER_STATE_PLAYING || state === "PLAYER_STATE_PLAYING") return "playing"
  if (state === player.PLAYER_STATE_PAUSED || state === "PLAYER_STATE_PAUSED") return "paused"
  if (state === player.PLAYER_STATE_READY || state === "PLAYER_STATE_READY") return "ready"
  if (state === player.PLAYER_STATE_IDLE || state === "PLAYER_STATE_IDLE") return "idle"
  return "none"
}
