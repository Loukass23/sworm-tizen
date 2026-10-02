import { afterEach, describe, expect, it, vi } from "vitest"
import { act, render } from "@testing-library/react"
import { createRef } from "react"

/** A single in-memory stand-in for `webapis.avplay`, shared across tests. */
interface MockPlayer {
  events: string[]
  listener: Record<string, unknown>
  onTime?: (ms: number) => void
}

const mock: MockPlayer = { events: [], listener: {} }

function outlet(): HTMLElement {
  const target = document.getElementById("av-player")
  if (!target) throw new Error("av-player outlet missing")
  return target
}

function resetEnv(): void {
  mock.events = []
  mock.listener = {}
  mock.onTime = undefined
  // The Tizen engine is selected at module load from the presence of
  // `webapis.avplay`; it must exist (alongside the `#av-player` outlet) before
  // `MediaSurface` is imported below.
  window.webapis = { avplay: avplay as never }
  if (!document.getElementById("av-player")) {
    const el = document.createElement("div")
    el.id = "av-player"
    document.body.appendChild(el)
  }
  outlet().dataset.active = "false"
}

const avplay = {
  PLAYER_STATE_NONE: "NONE",
  PLAYER_STATE_IDLE: "IDLE",
  PLAYER_STATE_READY: "READY",
  PLAYER_STATE_PLAYING: "PLAYING",
  PLAYER_STATE_PAUSED: "PAUSED",
  open: vi.fn(() => mock.events.push("open")),
  close: vi.fn(() => mock.events.push("close")),
  prepare: vi.fn(() => mock.events.push("prepare")),
  play: vi.fn(() => mock.events.push("play")),
  pause: vi.fn(() => mock.events.push("pause")),
  stop: vi.fn(() => mock.events.push("stop")),
  seekTo: vi.fn((...args: [number, (() => void)?, (() => void)?]) => {
    void args
    mock.events.push("seekTo")
  }),
  jumpForward: vi.fn(),
  jumpBackward: vi.fn(),
  getCurrentTime: vi.fn(() => 0),
  getDuration: vi.fn(() => 0),
  getState: vi.fn(() => "NONE"),
  getTotalTrackInfo: vi.fn(() => [] as unknown[]),
  setSelectTrack: vi.fn(),
  setDisplayRect: vi.fn(() => mock.events.push("setDisplayRect")),
  setDisplayMethod: vi.fn(() => mock.events.push("setDisplayMethod")),
  setListener: vi.fn((listener: Record<string, unknown>) => {
    mock.listener = listener
    mock.onTime = listener.oncurrentplaytime as ((ms: number) => void) | undefined
  }),
  setTimeoutForBuffering: vi.fn(() => mock.events.push("setTimeoutForBuffering")),
  prepareAsync: vi.fn((onSuccess?: () => void) => {
    mock.events.push("prepareAsync")
    onSuccess?.()
  }),
}

resetEnv()

// Imported *after* the environment is staged, so `IS_TIZEN` resolves true.
const { MediaSurface } = await import("./MediaSurface")
type MediaSurfaceHandle = import("./MediaSurface").MediaSurfaceHandle

afterEach(() => {
  vi.clearAllMocks()
  mock.events = []
  mock.listener = {}
  mock.onTime = undefined
  outlet().dataset.active = "false"
})

describe("MediaSurface (Tizen AVPlay)", () => {
  it("runs the native lifecycle in order: open → rect → listener → prepare → play", () => {
    render(<MediaSurface src="https://cdn/movie.mp4" key="a" />)

    expect(mock.events).toEqual([
      "open",
      "setDisplayRect",
      "setDisplayMethod",
      "setTimeoutForBuffering",
      "prepareAsync",
      "play",
    ])
    expect(avplay.open).toHaveBeenCalledWith("https://cdn/movie.mp4")
  })

  it("seeks to the resume position after prepare, before play", () => {
    render(<MediaSurface src="https://cdn/movie.mp4" startPosition={120} key="b" />)

    expect(mock.events).toContain("seekTo")
    expect(avplay.seekTo).toHaveBeenCalledWith(120_000, expect.any(Function), expect.any(Function))
    // The seek's own success callback is what starts playback.
    const calls = avplay.seekTo.mock.calls as unknown as Array<[number, () => void, () => void]>
    act(() => calls.at(-1)?.[1]())
    expect(mock.events.at(-1)).toBe("play")
  })

  it("routes native callbacks (time, buffering, completion) to the OSD", () => {
    const onTimeUpdate = vi.fn()
    const onBufferingChange = vi.fn()
    const onEnded = vi.fn()
    render(
      <MediaSurface
        src="https://cdn/movie.mp4"
        key="c"
        onTimeUpdate={onTimeUpdate}
        onBufferingChange={onBufferingChange}
        onEnded={onEnded}
      />,
    )

    act(() => {
      ;(mock.listener.onbufferingstart as () => void)()
      ;(mock.listener.onbufferingcomplete as () => void)()
      mock.onTime?.(12_345)
      ;(mock.listener.onstreamcompleted as () => void)()
    })

    expect(onBufferingChange).toHaveBeenNthCalledWith(1, true)
    expect(onBufferingChange).toHaveBeenNthCalledWith(2, false)
    expect(onTimeUpdate).toHaveBeenCalledWith(12.345, 0)
    expect(onEnded).toHaveBeenCalledTimes(1)
  })

  it("tears the native session down on unmount (listener, stop, close)", () => {
    const { unmount } = render(<MediaSurface src="https://cdn/movie.mp4" key="d" />)
    unmount()

    expect(avplay.setListener).toHaveBeenLastCalledWith({})
    expect(avplay.stop).toHaveBeenCalled()
    expect(avplay.close).toHaveBeenCalled()
    expect(outlet().dataset.active).toBe("false")
  })

  it("falls back to an HTML5 <video> plane when prepare fails", () => {
    avplay.prepareAsync.mockImplementationOnce((_ok?: () => void, onError?: (e: unknown) => void) => {
      mock.events.push("prepareAsync")
      onError?.(new Error("unsupported codec"))
    })

    const onError = vi.fn()
    const { container } = render(
      <MediaSurface src="https://cdn/unsupported.mkv" key="e" onError={onError} />,
    )

    expect(onError).not.toHaveBeenCalled()
    expect(container.querySelector("video")).not.toBeNull()
    expect(outlet().dataset.active).toBe("false")
    expect(avplay.stop).toHaveBeenCalled()
    expect(avplay.close).toHaveBeenCalled()
  })

  it("drives the imperative handle onto the HTML5 plane once fallen back", async () => {
    avplay.prepareAsync.mockImplementationOnce((_ok?: () => void, onError?: (e: unknown) => void) => {
      onError?.(new Error("unsupported codec"))
    })

    const handle = createRef<MediaSurfaceHandle>()
    const { container } = render(<MediaSurface ref={handle} src="https://cdn/unsupported.mkv" key="f" />)

    const video = container.querySelector("video")
    expect(video).not.toBeNull()
    expect(handle.current).not.toBeNull()

    // The handle owns the `<video>` plane now: an absolute seek lands on the
    // element, and `play()` never reaches the (closed) AVPlay singleton.
    const playCalls = avplay.play.mock.calls.length
    await act(async () => {
      handle.current?.seek(42)
      await handle.current?.play()
    })
    expect((video as HTMLVideoElement).currentTime).toBe(42)
    expect(avplay.play.mock.calls.length).toBe(playCalls)
  })
})
