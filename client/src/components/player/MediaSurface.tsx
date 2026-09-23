import { forwardRef, useEffect, useImperativeHandle, useRef } from "react"
import { toAbsoluteUrl } from "@/lib/api"

export type PlayerPlaybackState = "none" | "idle" | "ready" | "playing" | "paused"

/** A selectable audio track exposed to the OSD. */
export interface AudioTrack {
  /** Native track index, passed back to `setSelectTrack("AUDIO", index)`. */
  index: number
  /** ISO-ish language code (`eng`, `fre`, …) when it could be determined. */
  language: string | null
  /** Display label; falls back to `Track <n>` when no language is known. */
  label: string
}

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

function avplay(): WebApisAvPlay | undefined {
  return window.webapis?.avplay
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
      outlet.dataset.active = "true"

      const fail = (stage: string, error: unknown) => {
        if (disposed) return
        console.error(`[avplay] ${stage} failed`, error)
        callbacksRef.current.onError?.(`Playback failed (${stage})`)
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
          onerror: (errorType) => fail("native", errorType),
        })

        const onPrepared = () => {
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
          player.prepareAsync(onPrepared, (error) => fail("prepare", error))
        } else {
          player.prepare()
          onPrepared()
        }
      } catch (error) {
        fail("open", error)
      }

      return () => {
        disposed = true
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

    // --- Imperative handle (engine-agnostic) ------------------------------
    useImperativeHandle(
      ref,
      () => ({
        play: () => {
          const player = avplay()
          if (player) {
            try {
              player.play()
            } catch {
              // ignore
            }
            return Promise.resolve()
          }
          const video = videoRef.current
          if (video) return video.play().catch(() => undefined)
          return Promise.resolve()
        },
        pause: () => {
          const player = avplay()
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
          const player = avplay()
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
          const player = avplay()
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
          const player = avplay()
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
          const player = avplay()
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
          const player = avplay()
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
          const player = avplay()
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
          const player = avplay()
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
          const player = avplay()
          if (!player) return
          try {
            player.setSelectTrack("AUDIO", index)
          } catch {
            // ignore
          }
        },
      }),
      [],
    )

    if (IS_TIZEN) {
      // The actual `<object>` is the app-lifetime `AvPlayOutlet`; this component
      // only drives the global AVPlay API.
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

/**
 * Map native `getTotalTrackInfo()` entries onto the OSD's audio track model.
 *
 * AVPlay reports `extra_info` as a JSON **string** (e.g.
 * `{"language":"eng"}`), so it must be parsed — reading `extra_info.language`
 * directly yields `undefined`. When parsing fails or no language is present the
 * track is labelled by its index so it stays selectable.
 */
function readAudioTracks(infos: AvPlayTrackInfo[]): AudioTrack[] {
  return infos
    .filter((info) => info.type === "AUDIO")
    .map((info) => {
      const language = extractLanguage(info)
      return {
        index: info.index,
        language,
        label: language ?? `Track ${info.index + 1}`,
      }
    })
}

function extractLanguage(info: AvPlayTrackInfo): string | null {
  if (typeof info.extra_info === "string" && info.extra_info.trim()) {
    try {
      const parsed = JSON.parse(info.extra_info) as { language?: unknown; lang?: unknown }
      const raw = parsed.language ?? parsed.lang
      if (typeof raw === "string" && raw.trim()) return raw.trim()
    } catch {
      // Not valid JSON — fall through to the plain `language` field.
    }
  }
  if (typeof info.language === "string" && info.language.trim()) return info.language.trim()
  return null
}
