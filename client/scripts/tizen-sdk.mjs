import { existsSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

/**
 * Single source of truth for the Tizen SDK used to package and deploy.
 *
 * A machine often has two SDKs installed:
 *   1. Tizen Studio            (`C:\tizen-studio`, data in `C:\tizen-studio-data`)
 *   2. The VS Code Tizen extension's bundled SDK
 *      (`%USERPROFILE%\.tizen-extension-platform\server\sdktools`) whose signing
 *      profiles live in `<sdk>\sdk-data\profile\profiles.xml`.
 *
 * They keep *separate* `profiles.xml` stores, so a certificate created with one
 * is invisible to the other. The extension exports `TIZEN_SDK_ROOT` /
 * `TIZEN_TOOLS_PATH` / `TIZEN_CLI_PATH`; when those are present we prefer that
 * SDK (it is the one that owns the user's signing profile), otherwise we fall
 * back to Tizen Studio. Both `package:wgt` and `deploy:tizen` go through here so
 * packaging, signing and installing always use the *same* SDK.
 */

const isWin = process.platform === "win32"

/** Candidate SDKs in preference order, each with a `tizen` and `sdb` location. */
export function tizenSdkCandidates() {
  const candidates = []

  const extRoot = process.env.TIZEN_SDK_ROOT || process.env.TIZEN_SDK
  // Fall back to the extension's default install location when its env vars are
  // not exported (e.g. a plain terminal instead of the VS Code integrated one).
  const extDefault = join(
    homedir(),
    ".tizen-extension-platform",
    "server",
    "sdktools",
    "data",
  )
  const extData = extRoot || (existsSync(extDefault) ? extDefault : null)
  if (extData) {
    candidates.push({
      name: "vscode-extension",
      cliDir: process.env.TIZEN_CLI_PATH || join(extData, "tools", "ide", "bin"),
      toolsDir: process.env.TIZEN_TOOLS_PATH || join(extData, "tools"),
    })
  }

  const studio = process.env.TIZEN_STUDIO || "C:\\tizen-studio"
  candidates.push({
    name: "tizen-studio",
    cliDir: join(studio, "tools", "ide", "bin"),
    toolsDir: join(studio, "tools"),
  })

  return candidates
}

function firstExisting(dir, name) {
  if (!dir) return null
  const exts = isWin ? [".bat", ".cmd", ".exe", ""] : [""]
  for (const ext of exts) {
    const candidate = join(dir, `${name}${ext}`)
    if (existsSync(candidate)) return candidate
  }
  return null
}

/**
 * Resolve the SDK to use, prepend its `tizen`/`sdb` directories to `PATH`, and
 * return `{ name, tizen, sdb, cliDir, toolsDir }` (or `null` if none is found,
 * in which case the caller should fall back to bare `tizen`/`sdb`).
 *
 * Idempotent: repeated calls are cheap and do not duplicate PATH entries.
 */
let cached
export function useTizenSdk() {
  if (cached !== undefined) return cached

  const found = []
  for (const sdk of tizenSdkCandidates()) {
    const tizen = firstExisting(sdk.cliDir, "tizen")
    const sdb = firstExisting(sdk.toolsDir, "sdb")
    if (tizen && sdb) found.push({ ...sdk, tizen, sdb })
  }

  if (found.length > 1) {
    console.warn(
      `[tizen-sdk] ${found.length} Tizen SDKs detected — using "${found[0].name}":\n` +
        found.map((s) => `  - ${s.name}: ${s.tizen}`).join("\n") +
        "\n  Signing profiles are per-SDK; force one with TIZEN_STUDIO or by removing the other from PATH.",
    )
  }

  const chosen = found[0]
  if (chosen) {
    const sep = isWin ? ";" : ":"
    const dirs = [chosen.cliDir, chosen.toolsDir].filter((d) => existsSync(d))
    // Force the chosen SDK to the *front* of PATH so any child process (and
    // `where`/`which`) also resolves its `tizen`/`sdb`, not another SDK's.
    const parts = (process.env.PATH || "").split(sep).filter(Boolean)
    const rest = parts.filter((p) => !dirs.includes(p))
    process.env.PATH = [...dirs, ...rest].join(sep)
    cached = chosen
    return cached
  }

  cached = null
  return cached
}
