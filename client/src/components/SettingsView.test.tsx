import { beforeEach, describe, expect, it, vi } from "vitest"
import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { getSetting } from "@/lib/settings"
import { SettingsView } from "./SettingsView"

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return {
    ...actual,
    detectHarborBackups: vi.fn(),
    importHarborBackup: vi.fn(),
    fetchProviders: vi.fn(),
    fetchTrackingStatus: vi.fn(),
    trackingConnect: vi.fn(),
    trackingDisconnect: vi.fn(),
    trackingPoll: vi.fn(),
    triggerScan: vi.fn(),
  }
})

import { detectHarborBackups, fetchProviders, fetchTrackingStatus } from "@/lib/api"

const status = (
  overrides: Partial<import("@/lib/api").TrackingStatus> = {},
): import("@/lib/api").TrackingStatus => ({
  provider: "simkl",
  label: "Simkl",
  configured: false,
  connected: false,
  user: null,
  ...overrides,
})

describe("SettingsView", () => {
  beforeEach(() => {
    vi.mocked(detectHarborBackups).mockReset()
    vi.mocked(detectHarborBackups).mockResolvedValue({ files: [] })
    vi.mocked(fetchProviders).mockReset()
    vi.mocked(fetchTrackingStatus).mockReset()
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
    vi.mocked(fetchTrackingStatus).mockResolvedValue(status())

    render(<SettingsView onNavigate={vi.fn()} />)

    expect(await screen.findByText("torrentio.strem.fun")).toBeInTheDocument()
    expect(screen.getByText(/TorBox: configured/)).toBeInTheDocument()
    expect(screen.getByText(/Simkl: not configured/)).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Rescan library" })).toBeInTheDocument()
  })

  it("offers Connect when the tracker is configured but disconnected", async () => {
    vi.mocked(fetchProviders).mockResolvedValue({ addons: [], torbox_configured: false })
    vi.mocked(fetchTrackingStatus).mockResolvedValue(status({ configured: true }))

    render(<SettingsView onNavigate={vi.fn()} />)

    expect(await screen.findByRole("button", { name: "Connect" })).toBeInTheDocument()
    expect(screen.getByText(/No Stremio addons configured/)).toBeInTheDocument()
  })

  it("renders Harbor's eleven themes and applies the selected one", async () => {
    vi.mocked(fetchProviders).mockResolvedValue({ addons: [], torbox_configured: false })
    vi.mocked(fetchTrackingStatus).mockResolvedValue(status())

    render(<SettingsView onNavigate={vi.fn()} />)

    const nord = await screen.findByRole("button", { name: "Theme Nord" })
    expect(screen.getAllByRole("button", { name: /^Theme / })).toHaveLength(11)

    await userEvent.click(nord)

    expect(getSetting("theme")).toBe("nord")
    expect(document.documentElement.dataset.theme).toBe("nord")
  })

  it("renders detected Harbor backup and allows importing", async () => {
    vi.mocked(fetchProviders).mockResolvedValue({ addons: [], torbox_configured: false })
    vi.mocked(fetchTrackingStatus).mockResolvedValue(status())
    vi.mocked(detectHarborBackups).mockResolvedValue({
      files: [
        {
          name: "harbor-backup-2026-10-01.harbx",
          size: 1024,
          exported_at: "2026-10-01T10:00:00Z",
        },
      ],
    })

    render(<SettingsView onNavigate={vi.fn()} />)

    expect(await screen.findByText(/harbor-backup-2026-10-01.harbx/)).toBeInTheDocument()
    expect(
      screen.getByRole("button", { name: "Import harbor-backup-2026-10-01.harbx" }),
    ).toBeInTheDocument()
  })
})
