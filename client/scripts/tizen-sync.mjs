import { access, copyFile, mkdir, readFile, writeFile } from "node:fs/promises"
import { constants, readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const here = dirname(fileURLToPath(import.meta.url))
const clientRoot = resolve(here, "..")
const tizenDir = resolve(clientRoot, "tizen")
const distDir = resolve(clientRoot, "dist")

/**
 * The server IP baked into `config.xml`. Prefers the `SWORMHARBOR_SERVER_IP` env var,
 * then falls back to `client/.env`, so a plain `pnpm deploy:tizen` produces the
 * right Smart Hub preview URL without extra flags.
 */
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

const SERVER_IP = resolveServerIp()

/** Static Tizen project files copied to the root of the Vite build output. */
const TIZEN_FILES = ["config.xml", "tizen_web_project.yaml", ".tproject", "icon.png"]

/**
 * Replace the `YOUR_SERVER_IP` placeholder in config.xml with the configured
 * server IP (SWORMHARBOR_SERVER_IP) so the Smart Hub preview metadata points at the
 * real backend. Any other file is copied verbatim.
 */
async function copyTizenFile(source, destination) {
  if (!source.endsWith("config.xml")) {
    await copyFile(source, destination)
    return
  }
  const content = await readFile(source, "utf8")
  await writeFile(destination, content.replace(/YOUR_SERVER_IP/g, SERVER_IP), "utf8")
}

/**
 * Copies the Tizen project metadata next to the built Vite assets so the
 * `dist/` directory is a valid, packageable Tizen web project.
 */
export async function syncTizen() {
  try {
    await access(distDir, constants.F_OK)
  } catch {
    throw new Error(`Vite output not found at ${distDir}. Run "pnpm build" first.`)
  }

  await mkdir(distDir, { recursive: true })

  for (const file of TIZEN_FILES) {
    const source = resolve(tizenDir, file)
    try {
      await access(source, constants.F_OK)
      await copyTizenFile(source, resolve(distDir, file))
    } catch {
      console.warn(`[tizen-sync] skipped missing ${file}`)
    }
  }

  console.log(`[tizen-sync] Tizen metadata copied into ${distDir}`)
}

const invokedDirectly =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (invokedDirectly) {
  await syncTizen()
}
