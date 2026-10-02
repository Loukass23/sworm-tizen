import { beforeEach, describe, expect, it, vi } from "vitest"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { MovieDetailView } from "./MovieDetailView"
import type { CatalogDetail, CatalogItem, Playable } from "@/lib/api"

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return {
    ...actual,
    fetchCatalogDetail: vi.fn(),
    resolveCatalogStream: vi.fn(),
  }
})

import { fetchCatalogDetail, resolveCatalogStream } from "@/lib/api"

const item: CatalogItem = {
  imdb_id: "tt0137523",
  media_type: "movie",
  name: "Fight Club",
  year: 1999,
  poster_url: "https://img/p.jpg",
  backdrop_url: "https://img/b.jpg",
  description: "An insomniac office worker.",
}

const detail: CatalogDetail = {
  ...item,
  episodes: [],
  rating: 8.8,
  genres: ["Drama", "Thriller"],
  cast: ["Edward Norton", "Brad Pitt"],
  runtime: "139 min",
}

describe("MovieDetailView", () => {
  beforeEach(() => {
    vi.mocked(fetchCatalogDetail).mockReset()
    vi.mocked(resolveCatalogStream).mockReset()
  })

  it("renders rating, runtime, genres and cast from the meta endpoint", async () => {
    vi.mocked(fetchCatalogDetail).mockResolvedValue(detail)
    render(<MovieDetailView item={item} onPlay={vi.fn()} onBack={vi.fn()} />)

    expect(await screen.findByText("Fight Club")).toBeInTheDocument()
    expect(screen.getByText("8.8")).toBeInTheDocument()
    expect(screen.getByText("IMDb")).toBeInTheDocument()
    expect(screen.getByText("139 min")).toBeInTheDocument()
    expect(screen.getByText("Drama")).toBeInTheDocument()
    expect(screen.getByText("Thriller")).toBeInTheDocument()
    expect(screen.getByText(/Edward Norton, Brad Pitt/)).toBeInTheDocument()
    expect(fetchCatalogDetail).toHaveBeenCalledWith("movie", "tt0137523")
  })

  it("resolves the stream and hands a Playable to the player when Play is pressed", async () => {
    vi.mocked(fetchCatalogDetail).mockResolvedValue(detail)
    vi.mocked(resolveCatalogStream).mockResolvedValue({
      stream_url: "https://cdn/stream.mp4",
      stream: null,
      resume: null,
    })
    const onPlay = vi.fn()
    render(<MovieDetailView item={item} onPlay={onPlay} onBack={vi.fn()} />)

    fireEvent.click(await screen.findByRole("button", { name: "Play" }))
    await waitFor(() => expect(onPlay).toHaveBeenCalledTimes(1))

    const playable = onPlay.mock.calls[0][0] as Playable
    expect(playable.stream_url).toBe("https://cdn/stream.mp4")
    expect(playable.catalog?.imdb_id).toBe("tt0137523")
    expect(playable.catalog?.media_type).toBe("movie")
    expect(resolveCatalogStream).toHaveBeenCalledWith({
      imdb_id: "tt0137523",
      media_type: "movie",
      title: "Fight Club",
      year: 1999,
    })
  })

  it("surfaces an error when no stream can be resolved", async () => {
    vi.mocked(fetchCatalogDetail).mockResolvedValue(detail)
    vi.mocked(resolveCatalogStream).mockRejectedValue(new Error("no stream"))
    render(<MovieDetailView item={item} onPlay={vi.fn()} onBack={vi.fn()} />)

    fireEvent.click(await screen.findByRole("button", { name: "Play" }))
    expect(await screen.findByText(/No playable stream found for this title/)).toBeInTheDocument()
    expect(vi.mocked(resolveCatalogStream)).toHaveBeenCalledTimes(1)
  })
})
