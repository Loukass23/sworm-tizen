import { describe, expect, it } from "vitest"
import { generateQrDataUrl } from "./qrcode"

describe("generateQrDataUrl", () => {
  it("generates a base64 png data URL for a valid URL", async () => {
    const url = "http://192.168.1.100:8080/remote?code=XYZ123"
    const dataUrl = await generateQrDataUrl(url, 200)
    expect(dataUrl).toMatch(/^data:image\/png;base64,/)
    expect(dataUrl.length).toBeGreaterThan(100)
  })

  it("returns empty string for empty input", async () => {
    const dataUrl = await generateQrDataUrl("")
    expect(dataUrl).toBe("")
  })
})
