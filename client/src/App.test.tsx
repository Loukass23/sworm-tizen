import { beforeEach, describe, expect, it, vi } from "vitest"
import { act, fireEvent, render, screen } from "@testing-library/react"
import App from "./App"
import { getCurrentFocusKey, setFocus } from "@/lib/navigation"
import { roomNavKey } from "@/lib/rooms"
import type { CatalogItem } from "@/lib/api"

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return {
    ...actual,
    fetchCatalogs: vi.fn(),
    fetchCatalog: vi.fn(),
    fetchCatalogContinue: vi.fn(),
    fetchCatalogDetail: vi.fn(),
    fetchTrackingWatchlist: vi.fn(),
    resolveCatalogStream: vi.fn(),
  }
})

vi.mock("@/services/tizenDeepLink", () => ({
  onDeepLink: vi.fn(() => () => undefined),
}))

import {
  fetchCatalog,
  fetchCatalogContinue,
  fetchCatalogDetail,
  fetchCatalogs,
  fetchTrackingWatchlist,
  resolveCatalogStream,
} from "@/lib/api"

const movie: CatalogItem = {
  imdb_id: "tt0133093",
  media_type: "movie",
  name: "The Matrix",
  year: 1999,
  poster_url: null,
  backdrop_url: null,
  description: "A hacker learns the truth.",
}

describe("App catalog routing", () => {
  beforeEach(() => {
    vi.mocked(fetchCatalogs).mockResolvedValue([
      { id: "top", name: "Popular Movies", media_type: "movie" },
    ])
    vi.mocked(fetchCatalog).mockResolvedValue([movie])
    vi.mocked(fetchCatalogContinue).mockResolvedValue([])
    vi.mocked(fetchCatalogDetail).mockResolvedValue({
      ...movie,
      episodes: [],
      rating: 8.8,
      genres: ["Action"],
      cast: ["Keanu Reeves"],
      runtime: "136 min",
    })
    vi.mocked(fetchTrackingWatchlist).mockResolvedValue([])
    vi.mocked(resolveCatalogStream).mockResolvedValue({
      stream_url: "https://cdn/stream.mp4",
      stream: null,
      resume: null,
    })
  })

  it("opens a movie detail instead of playing when a movie card is selected", async () => {
    render(<App />)

    // Wait for the catalog to render, then select the movie card via the D-pad.
    // Cards dispatch their select on keyup (a held key opens the action menu).
    await screen.findAllByText("The Matrix")
    act(() => {
      setFocus("card-movie/top:tt0133093")
    })
    fireEvent.keyDown(window, { key: "Enter" })
    fireEvent.keyUp(window, { key: "Enter" })

    expect(await screen.findByRole("button", { name: "Play" })).toBeInTheDocument()
    expect(screen.getByText("★ 8.8")).toBeInTheDocument()
    // Selecting only opens the detail; the stream is not resolved until Play.
    expect(resolveCatalogStream).not.toHaveBeenCalled()
  })

  it("switches rooms from the top dock", async () => {
    render(<App />)

    await screen.findAllByText("The Matrix")
    act(() => {
      setFocus(roomNavKey("movies"))
    })
    fireEvent.keyDown(window, { key: "Enter" })

    expect(await screen.findByRole("heading", { name: "Movies" })).toBeInTheDocument()
  })

  it("returns to the current room's dock chip on Back", async () => {
    render(<App />)

    await screen.findAllByText("The Matrix")
    act(() => {
      setFocus("card-movie/top:tt0133093")
    })
    fireEvent.keyDown(window, { key: "Escape" })

    // Back lands on the menu (dock chip) of the tab you opened.
    expect(getCurrentFocusKey()).toBe(roomNavKey("home"))
  })
})
