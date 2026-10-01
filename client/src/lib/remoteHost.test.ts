import { describe, expect, it, vi } from "vitest"
import {
  dispatchNavKey,
  handleRemoteMessage,
  idleSnapshot,
  subscribeRemoteCommands,
} from "./remoteHost"

describe("remote host", () => {
  it("builds an idle snapshot", () => {
    const snapshot = idleSnapshot()
    expect(snapshot.idle).toBe(true)
    expect(snapshot.mediaTitle).toBeNull()
    expect(snapshot.proto).toBe(1)
  })

  it("routes a command to the first handler that consumes it", () => {
    const seen: string[] = []
    const unsubA = subscribeRemoteCommands((command) => {
      seen.push(`a:${command.action}`)
      return false
    })
    const unsubB = subscribeRemoteCommands((command) => {
      seen.push(`b:${command.action}`)
      return command.action === "toggle"
    })
    const unsubC = subscribeRemoteCommands((command) => {
      seen.push(`c:${command.action}`)
      return false
    })

    handleRemoteMessage(JSON.stringify({ t: "cmd", command: { action: "toggle" } }))
    expect(seen).toEqual(["a:toggle", "b:toggle"])

    unsubA()
    unsubB()
    unsubC()
  })

  it("ignores malformed and non-command messages", () => {
    const handler = vi.fn(() => true)
    const unsub = subscribeRemoteCommands(handler)
    handleRemoteMessage("not json")
    handleRemoteMessage(JSON.stringify({ t: "snapshot", snapshot: {} }))
    expect(handler).not.toHaveBeenCalled()
    unsub()
  })

  it("translates phone navigation into keyboard events", () => {
    const listener = vi.fn()
    window.addEventListener("keydown", listener)
    dispatchNavKey("select")
    dispatchNavKey("back")
    window.removeEventListener("keydown", listener)

    expect(listener).toHaveBeenCalledTimes(2)
    expect((listener.mock.calls[0][0] as KeyboardEvent).key).toBe("Enter")
    expect((listener.mock.calls[1][0] as KeyboardEvent).key).toBe("Escape")
  })
})
