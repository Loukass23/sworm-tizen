import QRCode from "qrcode"

/**
 * Generate a QR code data URL (image/png) for a given text (URL).
 * Sized appropriately for 10-foot TV viewing.
 */
export async function generateQrDataUrl(text: string, size = 200): Promise<string> {
  if (!text) return ""
  try {
    return await QRCode.toDataURL(text, {
      width: size,
      margin: 1,
      errorCorrectionLevel: "M",
      color: {
        dark: "#000000",
        light: "#ffffff",
      },
    })
  } catch {
    return ""
  }
}
