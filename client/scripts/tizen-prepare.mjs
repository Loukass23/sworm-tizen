import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

/**
 * Prepares the single Tizen web project at `client/tizen`.
 *
 * `client/tizen` is both the Tizen project root (config.xml, icon, tproject)
 * and the Vite build output (index.html, assets/), so the Tizen Studio / VS Code
 * extension sees one complete app and there is no separate `dist`/`wgt` copy to
 * keep in sync.
 *
 *   clean  — removes the previous Vite output (index.html, assets/, *.wgt),
 *            leaving the project metadata untouched.
 *   config — writes `config.xml` from `config.template.xml`, substituting the
 *            `YOUR_SERVER_IP` placeholder with SWORMHARBOR_SERVER_IP (or the
 *            value in `client/.env`).
 */

const here = dirname(fileURLToPath(import.meta.url))
const clientRoot = resolve(here, "..")
const tizenDir = resolve(clientRoot, "tizen")
// The config template lives *outside* `client/tizen` so it is never swept into
// the packaged WGT (the `tizen` CLI ignores tizen_web_project.yaml excludes).
const configTemplate = resolve(clientRoot, "tizen.config.template.xml")

/** The server IP baked into config.xml. Prefers env, then `client/.env`. */
function resolveServerIp() {
  if (process.env.SWORMHARBOR_SERVER_IP) return process.env.SWORMHARBOR_SERVER_IP
  try {
    const env = readFileSync(resolve(clientRoot, ".env"), "utf8")
    const match = env.match(/^\s*SWORMHARBOR_SERVER_IP\s*=\s*(.+?)\s*$/m)
    if (match) return match[1].trim().replace(/^["']|["']$/g, "")
  } catch {
    // No .env — fall through to the placeholder default.
  }
  return "127.0.0.1"
}

const mode = process.argv[2]

if (mode === "clean") {
  // Everything the build/packaging produces — but never the tracked project
  // metadata (config.template.xml, icon.png, .tproject, tizen_web_project.yaml).
  const generated = [
    "index.html",
    "assets",
    "config.xml",
    "author-signature.xml",
    "signature1.xml",
    ".manifest.tmp",
    "Release",
    ".tizen-rds",
    ".buildResult",
    ".sign",
  ]
  for (const entry of generated) {
    rmSync(join(tizenDir, entry), { recursive: true, force: true })
  }
  for (const entry of readdirSync(tizenDir)) {
    if (entry.endsWith(".wgt")) rmSync(join(tizenDir, entry), { force: true })
  }
  console.log("[tizen] cleaned previous build output")
} else if (mode === "config") {
  const template = readFileSync(configTemplate, "utf8")
  const ip = resolveServerIp()
  writeFileSync(join(tizenDir, "config.xml"), template.replace(/YOUR_SERVER_IP/g, ip), "utf8")
  console.log(`[tizen] config.xml written (server IP: ${ip})`)
} else {
  console.error("usage: tizen-prepare.mjs <clean|config>")
  process.exit(1)
}
