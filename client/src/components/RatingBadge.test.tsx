import { describe, expect, it } from "vitest"
import { render, screen } from "@testing-library/react"
import { RatingBadge } from "./RatingBadge"

describe("RatingBadge", () => {
  it("renders IMDb rating badge", () => {
    render(<RatingBadge source="imdb" value={8.4} />)
    expect(screen.getByText("IMDb")).toBeInTheDocument()
    expect(screen.getByText("8.4")).toBeInTheDocument()
  })

  it("renders TMDB percentage badge", () => {
    render(<RatingBadge source="tmdb" value={7.8} />)
    expect(screen.getByText("TMDB")).toBeInTheDocument()
    expect(screen.getByText("78%")).toBeInTheDocument()
  })

  it("returns null for null or 0 value", () => {
    const { container } = render(<RatingBadge source="imdb" value={null} />)
    expect(container.firstChild).toBeNull()
  })
})
