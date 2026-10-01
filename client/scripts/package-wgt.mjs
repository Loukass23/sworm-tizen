import { spawnSync } from "node:child_process"
import { existsSync, readdirSync, renameSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { useTizenSdk } from "./tizen-sdk.mjs"

const here = dirname(fileURLToPath(import.meta.url))
const clientRoot = resolve(here, "..")
// `client/tizen` is the single Tizen web project root: it holds config.xml,
// icon.png, .tproject and the Vite build output (index.html + assets). The
// signed .wgt is produced here too — there is no separate dist/wgt copy.
const projectDir = resolve(clientRoot, "tizen")

const flags = new Set(process.argv.slice(2))
const skipBuild = flags.has("--skip-build")
const profile = process.env.TIZEN_PROFILE ?? "SwormHarbor"

// Resolve one Tizen SDK and use its CLI for packaging, so signing always
// matches the SDK that owns the signing profile.
const sdk = useTizenSdk()
const tizenBin = sdk?.tizen ?? "tizen"

function quote(value) {
  return /[\s"]/.test(value) ? `"${value.replace(/"/g, '\\"')}"` : value
}

function runShell(command, args, options = {}) {
  const line = [command, ...args].map(quote).join(" ")
  console.log(`\n$ ${line}`)
  const result = spawnSync(line, { encoding: "utf8", shell: true, cwd: options.cwd })
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`
  if (output.trim()) console.log(output.trim())
  return { status: result.status ?? 1, output }
}

/** Moves any produced .wgt into the Tizen project root. */
function relocateWgt() {
  const found = []
  for (const dir of [projectDir, clientRoot]) {
    if (!existsSync(dir)) continue
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith(".wgt")) continue
      const from = join(dir, entry.name)
      const to = join(projectDir, entry.name)
      if (from !== to) {
        try {
          renameSync(from, to)
        } catch {
          continue
        }
      }
      found.push(to)
    }
  }
  return [...new Set(found)]
}

try {
  if (!skipBuild) {
    // A TV package must inject the Samsung webapis bootstrap, so build with
    // Vite's `tizen` mode rather than the plain web build.
    const build = runShell("pnpm", ["build:tizen"])
    if (build.status !== 0) throw new Error("tizen build failed")
  }

  const version = runShell(tizenBin, ["version"])
  if (version.status !== 0) {
    console.error("\n[package:wgt] Tizen CLI not found on PATH.")
    console.error("[package:wgt] Install Tizen Studio with a Samsung signing profile, then retry.")
    process.exit(1)
  }
  if (sdk) console.log(`[package:wgt] Using Tizen SDK: ${sdk.name} (${sdk.tizen})`)

  const packaged = runShell(tizenBin, ["package", "-t", "wgt", "-s", profile, "--", projectDir], {
    cwd: projectDir,
  })

  if (packaged.status === 0) {
    const produced = relocateWgt()
    console.log(`\n[package:wgt] Done: ${produced.join(", ") || "(no .wgt found)"}`)
  } else {
    console.error(`\n[package:wgt] tizen package failed (profile: ${profile}).`)
    console.error("[package:wgt] A physical Samsung TV requires a Samsung certificate profile whose")
    console.error("            distributor certificate has the TV's DUID registered")
    console.error("            (Certificate Manager -> Samsung > TV). List profiles with:")
    console.error("              tizen security-profiles list")
    process.exitCode = 1
  }
} catch (error) {
  console.error(`\n[package:wgt] ${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
}
