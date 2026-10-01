import { afterEach, describe, expect, it, vi } from "vitest"
import { act, fireEvent, render, screen } from "@testing-library/react"
import { RoomNav } from "./RoomNav"
import { setFocus } from "@/lib/navigation"
import { ROOMS, roomNavKey } from "@/lib/rooms"

describe("RoomNav", () => {
  it("renders a chip for every room and marks the active one", () => {
    render(<RoomNav active="movies" onNavigate={vi.fn()} />)

    for (const room of ROOMS) {
      expect(screen.getByRole("button", { name: room.label })).toBeInTheDocument()
    }
    expect(screen.getByRole("button", { name: "Movies" })).toHaveAttribute(
      "aria-current",
      "page",
    )
    expect(screen.getByRole("button", { name: "Home" })).not.toHaveAttribute("aria-current")
  })

  it("navigates when a focused chip receives Enter", () => {
    const onNavigate = vi.fn()
    render(<RoomNav active="home" onNavigate={onNavigate} />)

    act(() => {
      setFocus(roomNavKey("shows"))
    })
    fireEvent.keyDown(window, { key: "Enter" })

    expect(onNavigate).toHaveBeenCalledWith("shows")
  })

  it("scrolls the active room back to the top when a chip takes focus", () => {
    const scroller = document.createElement("div")
    scroller.setAttribute("data-room-scroll", "")
    const scrollTo = vi.fn()
    scroller.scrollTo = scrollTo as unknown as Element["scrollTo"]
    document.body.appendChild(scroller)
    scrollers.push(scroller)

    render(<RoomNav active="home" onNavigate={vi.fn()} />)

    act(() => {
      setFocus(roomNavKey("shows"))
      setFocus(roomNavKey("home"))
    })

    expect(scrollTo).toHaveBeenCalledWith({ top: 0, behavior: "smooth" })
  })
})

const scrollers: HTMLElement[] = []

afterEach(() => {
  for (const el of scrollers.splice(0)) el.remove()
})
