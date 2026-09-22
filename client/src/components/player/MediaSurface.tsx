import { forwardRef, useEffect, useImperativeHandle, useRef } from "react"

export interface MediaSurfaceHandle {
  play: () => Promise<void>
  pause: () => void
  seek: (seconds: number) => void
  setSource: (url: string) => void
  getCurrentTime: () => number
  getDuration: () => number
}

export interface MediaSurfaceProps {
  src: string
  onTimeUpdate?: (time: number, duration: number) => void
  onPlayStateChange?: (playing: boolean) => void
  onEnded?: () => void
}

const IS_TIZEN = typeof window !== "undefined" && !!window.webapis?.avplay

function avplay(): WebApisAvPlay | undefined {
  return window.webapis?.avplay
}

/**
 * Decoupled render surface.
 *
 * On a standard browser this owns an HTML5 `<video>` element. On Tizen it swaps
 * in Samsung's native `<object type="application/avplayer">` driven through
 * `webapis.avplay` (open / prepare / play / pause / seekTo). Both engines hide
 * behind the same imperative handle, so the OSD is fully decoupled.
 */
export const MediaSurface = forwardRef<MediaSurfaceHandle, MediaSurfaceProps>(
  function MediaSurface({ src, onTimeUpdate, onPlayStateChange, onEnded }, ref) {
    const videoRef = useRef<HTMLVideoElement>(null)
    const objectRef = useRef<HTMLObjectElement>(null)

    // Open / prepare / play the native player, then poll playback time.
    useEffect(() => {
      if (!IS_TIZEN) return
      const player = avplay()
      if (!player) return

      player.open(src)
      player.prepare()
      player.play()
      onPlayStateChange?.(true)

      const id = window.setInterval(() => {
        try {
          onTimeUpdate?.(player.getCurrentTime() / 1000, player.getDuration() / 1000)
        } catch {
          // Player not ready yet — skip this tick.
        }
      }, 500)

      return () => window.clearInterval(id)
    }, [src, onTimeUpdate, onPlayStateChange])

    useImperativeHandle(ref, () => ({
      play: () => {
        const player = avplay()
        if (player) {
          player.play()
          return Promise.resolve()
        }
        return videoRef.current?.play() ?? Promise.resolve()
      },
      pause: () => {
        const player = avplay()
        if (player) player.pause()
        else videoRef.current?.pause()
      },
      seek: (seconds: number) => {
        const player = avplay()
        if (player) player.seekTo(Math.floor(seconds * 1000))
        else if (videoRef.current) videoRef.current.currentTime = seconds
      },
      setSource: (url: string) => {
        const player = avplay()
        if (player) {
          player.open(url)
          player.prepare()
        } else if (videoRef.current) {
          videoRef.current.src = url
          videoRef.current.load()
        }
      },
      getCurrentTime: () => {
        const player = avplay()
        if (player) return player.getCurrentTime() / 1000
        return videoRef.current?.currentTime ?? 0
      },
      getDuration: () => {
        const player = avplay()
        if (player) return player.getDuration() / 1000
        return videoRef.current?.duration ?? 0
      },
    }), [])

    if (IS_TIZEN) {
      return (
        <object
          ref={objectRef}
          id="av-player"
          type="application/avplayer"
          className="media-surface"
          aria-label="video"
        />
      )
    }

    return (
      <video
        ref={videoRef}
        className="media-surface"
        src={src}
        autoPlay
        playsInline
        onTimeUpdate={(event) =>
          onTimeUpdate?.(event.currentTarget.currentTime, event.currentTarget.duration)
        }
        onPlay={() => onPlayStateChange?.(true)}
        onPause={() => onPlayStateChange?.(false)}
        onEnded={onEnded}
      />
    )
  },
)
