import { describe, expect, it, vi } from "vitest"
import { act, fireEvent, render, renderHook } from "@testing-library/react"
import { FocusContext, getCurrentFocusKey, mediaActionFor, setFocus, useBackKey, useFocusable } from "./navigation"

describe("media key mapping", () => {
  it("maps the Tizen transport keycodes", () => {
    expect(mediaActionFor(415, "")).toBe("playPause")
    expect(mediaActionFor(19, "")).toBe("playPause")
    expect(mediaActionFor(413, "")).toBe("stop")
    expect(mediaActionFor(412, "")).toBe("rewind")
    expect(mediaActionFor(417, "")).toBe("fastForward")
  })

  it("maps the four colour keys", () => {
    expect(mediaActionFor(403, "")).toBe("red")
    expect(mediaActionFor(404, "")).toBe("green")
    expect(mediaActionFor(405, "")).toBe("yellow")
    expect(mediaActionFor(406, "")).toBe("blue")
  })

  it("falls back to the DOM key name", () => {
    expect(mediaActionFor(0, "MediaPlayPause")).toBe("playPause")
    expect(mediaActionFor(0, "MediaRewind")).toBe("rewind")
    expect(mediaActionFor(0, "ColorF0Red")).toBe("red")
  })

  it("ignores navigation and selection keys", () => {
    expect(mediaActionFor(37, "ArrowLeft")).toBeNull()
    expect(mediaActionFor(13, "Enter")).toBeNull()
    expect(mediaActionFor(10009, "")).toBeNull()
  })
})

describe("back-key stack", () => {
  function pressBack() {
    fireEvent.keyDown(window, { key: "Escape" })
  }

  it("runs only the most recently mounted handler", () => {
    const room = vi.fn()
    const player = vi.fn()
    const roomHook = renderHook(() => useBackKey(room))
    const playerHook = renderHook(() => useBackKey(player))

    pressBack()
    expect(player).toHaveBeenCalledTimes(1)
    expect(room).not.toHaveBeenCalled()

    // Unmounting the player restores the room as the innermost handler.
    playerHook.unmount()
    pressBack()
    expect(room).toHaveBeenCalledTimes(1)

    roomHook.unmount()
  })

  it("dispatches the Tizen hardware back key", () => {
    const handler = vi.fn()
    const hook = renderHook(() => useBackKey(handler))

    const event = new Event("tizenhwkey")
    ;(event as Event & { keyName?: string }).keyName = "back"
    window.dispatchEvent(event)

    expect(handler).toHaveBeenCalledTimes(1)
    hook.unmount()
  })
})

describe("focus boundary trap", () => {
  /** Register a focusable node in a scope and return nothing usable after. */
  function mountFocusable(scope: string, key: string) {
    function Fixture() {
      const { ref } = useFocusable({ focusKey: key })
      // A boundary is normally on the panel container; here the same node both
      // registers a focusable and declares the trap.
      return (
        <FocusContext.Provider value={scope}>
          <button ref={ref} data-testid={key}>
            {key}
          </button>
        </FocusContext.Provider>
      )
    }
    return render(<Fixture />)
  }

  it("keeps the ring inside an open boundary", () => {
    function PanelInner() {
      // The boundary node must sit *inside* the scope it traps, exactly as a
      // panel container wraps its own focusables.
      const { ref } = useFocusable({
        focusKey: "panel-root",
        focusable: false,
        isFocusBoundary: true,
      })
      const { ref: firstRef } = useFocusable({ focusKey: "panel-a" })
      const { ref: secondRef } = useFocusable({ focusKey: "panel-b" })
      return (
        <div ref={ref}>
          <button ref={firstRef}>A</button>
          <button ref={secondRef}>B</button>
        </div>
      )
    }
    function Panel() {
      return (
        <FocusContext.Provider value="panel">
          <PanelInner />
        </FocusContext.Provider>
      )
    }

    mountFocusable("root", "osd-a")
    const panel = render(<Panel />)
    // Land inside the trap, then try to move past its edge.
    act(() => setFocus("panel-a"))
    expect(getCurrentFocusKey()).toBe("panel-a")
    fireEvent.keyDown(window, { key: "ArrowLeft" })
    // Left of `panel-a` is the OSD (outer scope) — refused, so focus holds.
    expect(getCurrentFocusKey()).toBe("panel-a")

    panel.unmount()
  })
})
