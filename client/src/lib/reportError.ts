const BASE_URL = import.meta.env.VITE_API_BASE_URL || ""

/**
 * Fire-and-forget client-side error beacon.
 *
 * On-device there is no readable console, so runtime failures (including ones
 * that prevent the app from ever issuing an API request) are reported to the
 * backend, where they appear in the server log. Best-effort only.
 */
export function reportClientError(scope: string, detail: unknown): void {
  try {
    const text = `[${scope}] ${typeof detail === "string" ? detail : String(detail)}`.slice(0, 700)
    const url = `${BASE_URL}/api/v1/clientlog?msg=${encodeURIComponent(text)}`
    void fetch(url, { keepalive: true }).catch(() => undefined)
  } catch {
    // Never let the reporter itself throw.
  }
}
