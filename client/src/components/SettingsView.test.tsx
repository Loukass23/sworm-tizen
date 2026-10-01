import { beforeEach, describe, expect, it, vi } from "vitest"
import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { getSetting } from "@/lib/settings"
import { SettingsView } from "./SettingsView"

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return {
    ...actual,
    fetchProviders: vi.fn(),
    fetchSimklStatus: vi.fn(),
    simklConnect: vi.fn(),
    simklDisconnect: vi.fn(),
    simklPoll: vi.fn(),
    triggerScan: vi.fn(),
  }
})

import { fetchProviders, fetchSimklStatus } from "@/lib/api"

describe("SettingsView", () => {
  beforeEach(() => {
    vi.mocked(fetchProviders).mockReset()
    vi.mocked(fetchSimklStatus).mockReset()
  })

  it("lists configured sources and the TorBox state", async () => {
    vi.mocked(fetchProviders).mockResolvedValue({
      addons: [
        {
          url: "https://torrentio.strem.fun/manifest.json",
          host: "torrentio.strem.fun",
        },
      ],
      torbox_configured: true,
    })
    vi.mocked(fetchSimklStatus).mockResolvedValue({
      configured: false,
      connected: false,
      user: null,
    })

    render(<SettingsView onNavigate={vi.fn()} />)

    expect(await screen.findByText("torrentio.strem.fun")).toBeInTheDocument()
    expect(screen.getByText(/TorBox: configured/)).toBeInTheDocument()
    expect(screen.getByText(/Simkl: not configured/)).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Rescan library" })).toBeInTheDocument()
  })

  it("offers Connect when Simkl is configured but disconnected", async () => {
    vi.mocked(fetchProviders).mockResolvedValue({ addons: [], torbox_configured: false })
    vi.mocked(fetchSimklStatus).mockResolvedValue({
      configured: true,
      connected: false,
      user: null,
    })

    render(<SettingsView onNavigate={vi.fn()} />)

    expect(await screen.findByRole("button", { name: "Connect" })).toBeInTheDocument()
    expect(screen.getByText(/No Stremio addons configured/)).toBeInTheDocument()
  })

  it("renders Harbor's eleven themes and applies the selected one", async () => {
    vi.mocked(fetchProviders).mockResolvedValue({ addons: [], torbox_configured: false })
    vi.mocked(fetchSimklStatus).mockResolvedValue({
      configured: false,
      connected: false,
      user: null,
    })

    render(<SettingsView onNavigate={vi.fn()} />)

    const nord = await screen.findByRole("button", { name: "Theme Nord" })
    expect(screen.getAllByRole("button", { name: /^Theme / })).toHaveLength(11)

    await userEvent.click(nord)

    expect(getSetting("theme")).toBe("nord")
    expect(document.documentElement.dataset.theme).toBe("nord")
  })
})
