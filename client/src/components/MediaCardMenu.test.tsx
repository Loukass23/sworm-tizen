import { describe, expect, it, vi } from "vitest"
import { fireEvent, render, screen } from "@testing-library/react"
import { MediaCardMenu } from "./MediaCardMenu"

describe("MediaCardMenu", () => {
  it("renders the title and actions, selects one, then closes", () => {
    const onClose = vi.fn()
    const onWatched = vi.fn()
    render(
      <MediaCardMenu
        title="The Matrix"
        subtitle="Movie"
        actions={[
          { id: "play", label: "Play", onSelect: vi.fn() },
          { id: "watched", label: "Mark as watched", onSelect: onWatched },
        ]}
        onClose={onClose}
      />,
    )

    expect(screen.getByText("The Matrix")).toBeInTheDocument()
    fireEvent.click(screen.getByRole("button", { name: "Mark as watched" }))
    expect(onWatched).toHaveBeenCalledTimes(1)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it("closes on the hardware Back key", () => {
    const onClose = vi.fn()
    render(<MediaCardMenu title="X" actions={[]} onClose={onClose} />)

    fireEvent.keyDown(window, { key: "Escape" })

    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it("marks disabled actions as non-actionable", () => {
    const onSelect = vi.fn()
    render(
      <MediaCardMenu
        title="X"
        actions={[{ id: "watchlist", label: "Add to watchlist", onSelect, disabled: true }]}
        onClose={vi.fn()}
      />,
    )

    const button = screen.getByRole("button", { name: "Add to watchlist" })
    expect(button).toHaveAttribute("aria-disabled", "true")
    fireEvent.click(button)
    expect(onSelect).not.toHaveBeenCalled()
  })
})
