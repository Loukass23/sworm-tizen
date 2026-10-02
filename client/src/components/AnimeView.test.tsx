import { beforeEach, describe, expect, it, vi } from "vitest"
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { AnimeView } from "./AnimeView"
import { setFocus } from "@/lib/navigation"
import type { AnimeItem, AnimeRail } from "@/lib/api"

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return {
    ...actual,
    fetchAnimeBrowse: vi.fn(),
    fetchLibrary: vi.fn(),
    fetchMediaDetail: vi.fn(),
  }
})

import { fetchAnimeBrowse, fetchLibrary } from "@/lib/api"

const animeItem: AnimeItem = {
  source: "jikan",
  external_id: "5114",
  title: "Fullmetal Alchemist: Brotherhood",
  synopsis: "Two brothers search for the Philosopher's Stone.",
  poster_url: "https://cdn/fmab.jpg",
  episodes: 64,
  status: "Finished Airing",
  year: 2009,
}

const rail: AnimeRail = {
  id: "filter=airing",
  title: "Top Airing",
  items: [animeItem],
}

describe("AnimeView", () => {
  beforeEach(() => {
    vi.mocked(fetchAnimeBrowse).mockReset()
    vi.mocked(fetchLibrary).mockReset()
    vi.mocked(fetchLibrary).mockResolvedValue({
      items: [],
      page: 1,
      per_page: 30,
      total: 0,
      has_more: false,
    })
  })

  it("renders Jikan rails and opens the anime detail on select", async () => {
    vi.mocked(fetchAnimeBrowse).mockResolvedValue([rail])
    const onOpenAnime = vi.fn()

    render(<AnimeView onPlay={vi.fn()} onOpenAnime={onOpenAnime} onNavigate={vi.fn()} />)

    await waitFor(() => expect(fetchAnimeBrowse).toHaveBeenCalled())
    expect(await screen.findByText("Top Airing")).toBeInTheDocument()
    expect(screen.getAllByText("Fullmetal Alchemist: Brotherhood").length).toBeGreaterThan(0)

    act(() => {
      setFocus("card-filter=airing:mal-5114")
    })
    fireEvent.keyDown(window, { key: "Enter" })
    fireEvent.keyUp(window, { key: "Enter" })

    expect(onOpenAnime).toHaveBeenCalledTimes(1)
    expect(onOpenAnime).toHaveBeenCalledWith(expect.objectContaining({ external_id: "5114" }))
  })

  it("falls back to an empty state when the catalog is unreachable", async () => {
    vi.mocked(fetchAnimeBrowse).mockRejectedValue(new Error("offline"))

    render(<AnimeView onPlay={vi.fn()} onOpenAnime={vi.fn()} onNavigate={vi.fn()} />)

    expect(await screen.findByText("No anime found")).toBeInTheDocument()
  })
})
