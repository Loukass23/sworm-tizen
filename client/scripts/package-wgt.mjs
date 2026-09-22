import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { syncTizen } from "./tizen-sync.mjs"
import { createWgt } from "./wgt-zip.mjs"

const here = dirname(fileURLToPath(import.meta.url))
const clientRoot = resolve(here, "..")
const distDir = resolve(clientRoot, "dist")
const wgtDir = resolve(clientRoot, "wgt")

const flags = new Set(process.argv.slice(2))
const skipBuild = flags.has("--skip-build")
const useBuildWeb = flags.has("--build-web")
const zipMode = flags.has("--zip")
const profile = process.env.TIZEN_PROFILE ?? "SwormProfile"

/** Dev-only metadata that must not ship inside the widget. */
const WGT_EXCLUDE = [".tproject", "tizen_web_project.yaml", ".buildResult"]

const MISSING_WEB_PLUGIN = /NoClassDefFoundError|ClassNotFoundException|WebConstant/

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

function writeUnsigned(label) {
  mkdirSync(wgtDir, { recursive: true })
  const outputPath = join(wgtDir, label)
  const { count, files, bytes } = createWgt({ sourceDir: distDir, outputPath, exclude: WGT_EXCLUDE })
  console.log(`\n[package:wgt] Wrote ${outputPath}`)
  console.log(`[package:wgt] ${count} files, ${(bytes / 1024).toFixed(1)} KiB`)
  console.log(`[package:wgt]   ${files.slice(0, 10).join(", ")}${files.length > 10 ? ", …" : ""}`)
  return outputPath
}

/** Moves any produced .wgt (wherever the CLI wrote it) into wgt/. */
function relocateWgt() {
  const searchDirs = [wgtDir, clientRoot, distDir, resolve(distDir, ".buildResult")]
  const found = []
  for (const dir of searchDirs) {
    if (!existsSync(dir)) continue
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith(".wgt")) continue
      const from = join(dir, entry.name)
      const to = join(wgtDir, entry.name)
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

function printRemediation() {
  console.error(
    [
      "",
      "[package:wgt] The Tizen CLI is missing its Web App Development plugin",
      "(org/tizen/web/common/WebConstant). Fix one of:",
      '  • Tizen Studio → Package Manager → install "Web App Development" (+ Tizen CLI)',
      "  • upgrade to Tizen Studio 5.x and use its bundled CLI",
      "  • use the modern `dotnet tizen` baseline CLI",
      "Then re-run:  pnpm package:wgt",
    ].join("\n"),
  )
}

try {
  if (!skipBuild) {
    const build = runShell("pnpm", ["build"])
    if (build.status !== 0) throw new Error("client build failed")
  }

  await syncTizen()

  if (zipMode) {
    writeUnsigned("Sworm-unsigned.wgt")
  } else {
    const version = runShell("tizen", ["version"])
    if (version.status !== 0) {
      console.error("\n[package:wgt] Tizen CLI not found on PATH.")
      console.error("[package:wgt] Install Tizen Studio, or run `pnpm package:zip` for an unsigned archive.")
      process.exitCode = 1
      process.exit(1)
    }

    // Vite already produced the build, so `build-web` is optional. It is also
    // prone to the missing-WebConstant crash, so it is opt-in via --build-web.
    let projectDir = distDir
    if (useBuildWeb) {
      const buildResult = resolve(distDir, ".buildResult")
      if (existsSync(buildResult)) rmSync(buildResult, { recursive: true, force: true })
      const buildWeb = runShell("tizen", ["build-web", "--", distDir])
      if (buildWeb.status !== 0) {
        if (MISSING_WEB_PLUGIN.test(buildWeb.output)) printRemediation()
        throw new Error("tizen build-web failed")
      }
      projectDir = buildResult
    }

    mkdirSync(wgtDir, { recursive: true })
    // Proven invocation (jellyfin-tizen style): package the project dir, run
    // from wgt/ so the artifact lands there, then relocate if it went elsewhere.
    const packaged = runShell("tizen", ["package", "-t", "wgt", "-s", profile, "--", projectDir], {
      cwd: wgtDir,
    })

    if (packaged.status === 0) {
      const produced = relocateWgt()
      console.log(`\n[package:wgt] Done: ${produced.join(", ") || "(no .wgt found)"}`)
    } else if (MISSING_WEB_PLUGIN.test(packaged.output)) {
      printRemediation()
      console.error("\n[package:wgt] Falling back to an unsigned archive so you have an artifact now.")
      writeUnsigned("Sworm-unsigned.wgt")
      console.error("[package:wgt] NOTE: the unsigned .wgt cannot be installed on a TV until it is signed.")
      process.exitCode = 1
    } else {
      console.error(
        `\n[package:wgt] tizen package failed. If this is a signing error, create a profile:\n` +
          `  tizen security-profiles add -n ${profile} -a <author.p12> -p <password>\n` +
          `  tizen cli-config "default.profiles.path=<path>/profiles.xml"`,
      )
      process.exitCode = 1
    }
  }
} catch (error) {
  console.error(`\n[package:wgt] ${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
}
