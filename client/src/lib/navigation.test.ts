import { describe, expect, it } from "vitest"
import { mediaActionFor } from "./navigation"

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
