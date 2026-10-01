import { describe, expect, it } from "vitest"
import { fireEvent, render, screen } from "@testing-library/react"
import { Artwork } from "./Artwork"

describe("Artwork", () => {
  it("shows the title initial when there is no source", () => {
    const { container } = render(<Artwork className="card__poster" src={null} title="Heat" />)
    expect(container.querySelector(".card__poster")).toBeInTheDocument()
    expect(screen.getByText("H")).toBeInTheDocument()
    expect(container.querySelector("img")).toBeNull()
  })

  it("mounts the image and marks it loaded once it decodes", () => {
    const { container } = render(
      <Artwork className="card__poster" src="https://img/p.jpg" title="Heat" />,
    )
    const img = container.querySelector("img") as HTMLImageElement
    expect(img).toBeInTheDocument()
    expect(img).toHaveAttribute("src", "https://img/p.jpg")
    expect(img).toHaveAttribute("data-loaded", "false")

    fireEvent.load(img)
    expect(img).toHaveAttribute("data-loaded", "true")
  })

  it("drops the image and keeps the fallback when decoding fails", () => {
    const { container } = render(
      <Artwork className="card__poster" src="https://img/broken.jpg" title="Dune" />,
    )
    const img = container.querySelector("img") as HTMLImageElement
    fireEvent.error(img)

    expect(container.querySelector("img")).toBeNull()
    expect(screen.getByText("D")).toBeInTheDocument()
  })

  it("uses a placeholder initial for titles without an alphanumeric glyph", () => {
    render(<Artwork className="card__poster" src={null} title="—" />)
    expect(screen.getByText("?")).toBeInTheDocument()
  })
})
