import { beforeEach, describe, expect, it, vi } from "vitest"
import { fireEvent, render, screen } from "@testing-library/react"
import { PlayerScreen } from "./PlayerScreen"
import type { Playable } from "@/lib/api"

// The player must run in the HTML5 branch here (no `webapis.avplay`), so the
// AVPlay singleton is absent and `MediaSurface` renders a plain `<video>`.
vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return {
    ...actual,
    fetchStreamCandidates: vi.fn().mockResolvedValue([]),
    savePlaybackProgress: vi.fn(),
    saveCatalogProgress: vi.fn(),
    trackingScrobble: vi.fn(),
  }
})

const media: Playable = {
  key: "tt0137523",
  title: "Fight Club",
  stream_url: "https://cdn/movie.mp4",
  stream: null,
  poster_url: null,
  backdrop_url: null,
  media_id: null,
  resume: null,
  catalog: {
    imdb_id: "tt0137523",
    media_type: "movie",
    title: "Fight Club",
    poster_url: null,
    backdrop_url: null,
    year: 1999,
    season: null,
    episode: null,
  },
}

/**
 * Press the hardware back key as the remote would. `fireEvent` wraps the
 * dispatch in `act`, so the resulting state change flushes before assertions.
 */
function pressBack() {
  fireEvent.keyDown(window, { key: "Escape" })
}

describe("PlayerScreen leaving playback", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it("does not leave playback on a bare back press", () => {
    const onBack = vi.fn()
    render(<PlayerScreen media={media} onBack={onBack} />)

    pressBack()

    expect(onBack).not.toHaveBeenCalled()
    expect(screen.queryByText("Leave this stream?")).not.toBeInTheDocument()
  })

  it("asks for confirmation before leaving via the Back chip", () => {
    const onBack = vi.fn()
    render(<PlayerScreen media={media} onBack={onBack} />)

    fireEvent.click(screen.getByRole("button", { name: "Back" }))

    expect(screen.getByText("Leave this stream?")).toBeInTheDocument()
    expect(onBack).not.toHaveBeenCalled()

    // Back again cancels the prompt rather than leaving.
    pressBack()
    expect(screen.queryByText("Leave this stream?")).not.toBeInTheDocument()
    expect(onBack).not.toHaveBeenCalled()
  })

  it("leaves only once the prompt is confirmed", () => {
    const onBack = vi.fn()
    render(<PlayerScreen media={media} onBack={onBack} />)

    fireEvent.click(screen.getByRole("button", { name: "Back" }))
    fireEvent.click(screen.getByRole("button", { name: "Leave" }))

    expect(onBack).toHaveBeenCalledTimes(1)
  })

  it("keeps the viewer in playback when the prompt is dismissed with Keep watching", () => {
    const onBack = vi.fn()
    render(<PlayerScreen media={media} onBack={onBack} />)

    fireEvent.click(screen.getByRole("button", { name: "Back" }))
    fireEvent.click(screen.getByRole("button", { name: "Keep watching" }))

    expect(onBack).not.toHaveBeenCalled()
    expect(screen.queryByText("Leave this stream?")).not.toBeInTheDocument()
  })

  it("exposes Play/Pause as the primary transport control", () => {
    render(<PlayerScreen media={media} onBack={vi.fn()} />)

    expect(screen.getByRole("button", { name: "Pause" })).toBeInTheDocument()
    expect(screen.getByRole("button", { name: /Back 10 seconds/ })).toBeInTheDocument()
    expect(screen.getByRole("button", { name: /Forward 10 seconds/ })).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Streams" })).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Info" })).toBeInTheDocument()
  })
})
