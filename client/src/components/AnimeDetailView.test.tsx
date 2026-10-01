import { beforeEach, describe, expect, it, vi } from "vitest"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { AnimeDetailView } from "./AnimeDetailView"
import type { AnimeItem, Playable } from "@/lib/api"

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return { ...actual, fetchStreamCandidates: vi.fn() }
})

import { fetchStreamCandidates } from "@/lib/api"

const item: AnimeItem = {
  source: "jikan",
  external_id: "5114",
  title: "Fullmetal Alchemist: Brotherhood",
  synopsis: "Two brothers search for the Philosopher's Stone.",
  poster_url: "https://cdn/fmab.jpg",
  episodes: 64,
  status: "Finished Airing",
  year: 2009,
}

describe("AnimeDetailView", () => {
  beforeEach(() => {
    vi.mocked(fetchStreamCandidates).mockReset()
  })

  it("resolves the top candidate by title and hands a Playable to the player", async () => {
    vi.mocked(fetchStreamCandidates).mockResolvedValue([
      { url: "https://cdn/a.mp4", name: "1080p", description: null, quality: "1080p", via: "mock" },
    ])
    const onPlay = vi.fn()

    render(<AnimeDetailView item={item} onPlay={onPlay} onBack={vi.fn()} />)
    fireEvent.click(screen.getByRole("button", { name: "Play" }))

    await waitFor(() => expect(onPlay).toHaveBeenCalledTimes(1))
    const playable = onPlay.mock.calls[0][0] as Playable
    expect(playable.stream_url).toBe("https://cdn/a.mp4")
    expect(playable.target?.title).toBe("Fullmetal Alchemist: Brotherhood")
    expect(fetchStreamCandidates).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Fullmetal Alchemist: Brotherhood",
        media_type: "series",
        imdb_id: null,
      }),
    )
  })

  it("surfaces an error when no candidate is playable", async () => {
    vi.mocked(fetchStreamCandidates).mockResolvedValue([])

    render(<AnimeDetailView item={item} onPlay={vi.fn()} onBack={vi.fn()} />)
    fireEvent.click(screen.getByRole("button", { name: "Play" }))

    expect(await screen.findByText(/No playable stream found/)).toBeInTheDocument()
  })
})
