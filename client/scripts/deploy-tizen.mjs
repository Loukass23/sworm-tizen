import { spawnSync, spawn } from "node:child_process"
import { existsSync, readdirSync, statSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { useTizenSdk } from "./tizen-sdk.mjs"

const here = dirname(fileURLToPath(import.meta.url))
const clientRoot = resolve(here, "..")
// The Tizen web project root (config.xml + built assets + the signed .wgt).
const wgtDir = resolve(clientRoot, "tizen")

const APP_ID = "SwormHarborApp.SwormHarbor"
const PKG_ID = "SwormHarborApp"

// Set once in main() from the shared resolver so every `tizen`/`sdb` invocation
// (package, install, launch, uninstall, logs) uses one SDK.
let resolvedSdk = null

function printHelp() {
  console.log(`
SwormHarbor Tizen Deployment Tool

Usage:
  pnpm deploy:tizen [options]

Options:
  -t, --target <device>    Target device IP:port or serial (e.g. 192.168.178.26:26101)
  -p, --profile <name>     Tizen security profile to use (default: TIZEN_PROFILE or "SwormHarbor")
  --skip-build             Skip Vite build before packaging
  --skip-package           Skip packaging; deploy the existing .wgt directly
  --reinstall              Uninstall existing app before installing
  --launch-only            Only launch the already installed app on target
  --uninstall-only         Only uninstall the app from target
  --no-launch              Do not launch app after installation
  --logs                   Follow device logs with sdb dlog after launch
  -h, --help               Show this help message

Environment variables:
  TIZEN_TARGET             Default target device IP:port or serial
  TIZEN_DEVICE_IP          Target device IP (auto-appends :26101 and attempts connect)
  TIZEN_PROFILE            Default signing profile name
  TIZEN_STUDIO             Path to Tizen Studio installation directory
`)
}

function findBinary(name) {
  // Prefer the SDK the shared resolver picked, so packaging and installing
  // cannot disagree (e.g. package with the VS Code SDK, install with Tizen
  // Studio). This is the whole point of `tizen-sdk.mjs`.
  if (resolvedSdk) {
    if (name === "tizen") return resolvedSdk.tizen
    if (name === "sdb") return resolvedSdk.sdb
  }

  const isWin = process.platform === "win32"
  const exts = isWin ? [".bat", ".cmd", ".exe", ""] : [""]

  // 1. Check if it's already on PATH
  for (const ext of exts) {
    const fullName = `${name}${ext}`
    const check = spawnSync(isWin ? "where" : "which", [fullName], { encoding: "utf8" })
    if (check.status === 0 && check.stdout.trim()) {
      const p = check.stdout.trim().split(/\r?\n/)[0].trim()
      if (existsSync(p)) return p
    }
  }

  // 2. Check standard Tizen Studio paths
  const prefixes = [
    process.env.TIZEN_STUDIO,
    // VS Code Tizen extension SDK (data dir); its tools live under tools/.
    process.env.TIZEN_SDK_ROOT,
    process.env.TIZEN_SDK,
    "C:\\tizen-studio",
    "D:\\tizen-studio",
    "/opt/tizen-studio",
    process.env.HOME ? join(process.env.HOME, "tizen-studio") : null,
  ].filter(Boolean)

  for (const prefix of prefixes) {
    const candidatePaths = [
      join(prefix, "tools", isWin ? `${name}.exe` : name),
      join(prefix, "tools", "ide", "bin", isWin ? `${name}.bat` : name),
      join(prefix, "tools", isWin ? `${name}.bat` : name),
    ]
    for (const p of candidatePaths) {
      if (existsSync(p)) return p
    }
  }

  return name
}

function ensureTizenInPath() {
  const currentPath = process.env.PATH || ""
  const candidateDirs = [
    // Prefer the VS Code extension SDK when its env vars are present.
    process.env.TIZEN_CLI_PATH,
    process.env.TIZEN_TOOLS_PATH,
    process.env.TIZEN_SDK_ROOT ? join(process.env.TIZEN_SDK_ROOT, "tools", "ide", "bin") : null,
    process.env.TIZEN_SDK_ROOT ? join(process.env.TIZEN_SDK_ROOT, "tools") : null,
    process.env.TIZEN_STUDIO ? join(process.env.TIZEN_STUDIO, "tools") : null,
    process.env.TIZEN_STUDIO ? join(process.env.TIZEN_STUDIO, "tools", "ide", "bin") : null,
    "C:\\tizen-studio\\tools",
    "C:\\tizen-studio\\tools\\ide\\bin",
    "/opt/tizen-studio/tools",
    "/opt/tizen-studio/tools/ide/bin",
    process.env.HOME ? join(process.env.HOME, "tizen-studio", "tools") : null,
    process.env.HOME ? join(process.env.HOME, "tizen-studio", "tools", "ide", "bin") : null,
  ].filter(Boolean)

  const toAdd = candidateDirs.filter((d) => existsSync(d) && !currentPath.includes(d))
  if (toAdd.length > 0) {
    const separator = process.platform === "win32" ? ";" : ":"
    process.env.PATH = `${toAdd.join(separator)}${separator}${currentPath}`
  }
}

function quote(value) {
  return /[\s"]/.test(value) ? `"${value.replace(/"/g, '\\"')}"` : value
}

function runShell(command, args, options = {}) {
  const resolvedCmd = findBinary(command)
  const line = [resolvedCmd, ...args].map(quote).join(" ")
  console.log(`\n$ ${line}`)
  const result = spawnSync(line, {
    encoding: "utf8",
    shell: true,
    cwd: options.cwd,
    env: process.env,
  })
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`
  if (output.trim()) console.log(output.trim())
  return { status: result.status ?? 1, output }
}

function getAttachedDevices() {
  const sdbBin = findBinary("sdb")
  const res = spawnSync(quote(sdbBin), ["devices"], {
    encoding: "utf8",
    shell: true,
    env: process.env,
  })
  if (res.status !== 0 || !res.stdout) return []

  const lines = res.stdout.split(/\r?\n/)
  const devices = []
  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith("List of devices")) continue
    const parts = trimmed.split(/\s+/)
    if (parts.length >= 2) {
      devices.push({
        id: parts[0],
        state: parts[1],
        model: parts.slice(2).join(" ") || "Unknown",
      })
    }
  }
  return devices
}

function connectDevice(ip) {
  const target = ip.includes(":") ? ip : `${ip}:26101`
  console.log(`[deploy:tizen] Attempting to connect to ${target}...`)
  runShell("sdb", ["connect", target])
}

function resolveTarget(cliTarget) {
  let target = cliTarget || process.env.TIZEN_TARGET

  if (!target && process.env.TIZEN_DEVICE_IP) {
    connectDevice(process.env.TIZEN_DEVICE_IP)
    target = process.env.TIZEN_DEVICE_IP.includes(":")
      ? process.env.TIZEN_DEVICE_IP
      : `${process.env.TIZEN_DEVICE_IP}:26101`
  }

  const devices = getAttachedDevices()
  const onlineDevices = devices.filter((d) => d.state === "device")

  if (target) {
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(target)) {
      target = `${target}:26101`
    }
    const matched = onlineDevices.find((d) => d.id === target)
    console.log(`[deploy:tizen] Target specified: ${target} ${matched ? `(${matched.model})` : ""}`)
    return target
  }

  if (onlineDevices.length === 0) {
    console.error("\n[deploy:tizen] Error: No online Tizen devices or emulators found.")
    console.error("[deploy:tizen] Troubleshooting tips:")
    console.error("  1. Physical Samsung TV:")
    console.error("     - Enable Developer Mode on TV (Apps panel -> press 1 2 3 4 5 -> Turn ON -> enter PC IP).")
    console.error("     - Restart TV (hold power button on remote until Samsung logo appears).")
    console.error("     - Connect via CLI: sdb connect <TV_IP>:26101")
    console.error("     - Or run: pnpm deploy:tizen -t <TV_IP>:26101")
    console.error("  2. Tizen Emulator:")
    console.error("     - Start an emulator from Tizen Studio Emulator Manager.")
    process.exit(1)
  }

  const selected = onlineDevices[0]
  console.log(`[deploy:tizen] Auto-detected device: ${selected.id} (${selected.model})`)
  if (onlineDevices.length > 1) {
    console.log(`[deploy:tizen] (Other available devices: ${onlineDevices.slice(1).map((d) => d.id).join(", ")})`)
  }
  return selected.id
}

function findWgtFile() {
  if (!existsSync(wgtDir)) return null
  const candidates = readdirSync(wgtDir)
    .filter((f) => f.endsWith(".wgt"))
    .map((f) => ({
      name: f,
      path: join(wgtDir, f),
      mtime: statSync(join(wgtDir, f)).mtimeMs,
    }))
    .sort((a, b) => b.mtime - a.mtime)

  if (candidates.length === 0) return null
  // Prefer SwormHarbor.wgt if exists, otherwise newest
  const swormharbor = candidates.find((c) => c.name === "SwormHarbor.wgt")
  return swormharbor ? swormharbor.name : candidates[0].name
}

function printCertErrorGuide(profileName, target) {
  console.error(`
================================================================================
⚠️  SAMSUNG SMART TV CERTIFICATE REQUIRED
================================================================================
The target device rejected the installation because the package is signed with
a generic Tizen SDK certificate instead of a Samsung Certificate.

Physical Samsung Smart TVs require:
  1. A Samsung Certificate Profile signed by Samsung CA (not generic Tizen CA).
  2. The TV's DUID (Device Unique ID) registered in the Distributor Certificate.
  3. "Permit to install applications" granted to the device.

Step-by-step fix:
  Step 1: Open Tizen Studio Certificate Manager:
          C:\\tizen-studio\\tools\\certificate-manager\\certificate-manager.exe
          (Or in Tizen Studio: Tools > Certificate Manager)

  Step 2: Click "+" to add a new profile -> Select "Samsung" -> "TV".
          Sign in with your Samsung Developer account (free at developer.samsung.com).
          In the Distributor Certificate step, register your TV's DUID.

  Step 3: Open Device Manager:
          C:\\tizen-studio\\tools\\device-manager\\bin\\device-manager.exe
          Right-click your TV (${target}) and click:
          "Permit to install applications".

  Step 4: Re-deploy using your new Samsung profile name:
          pnpm deploy:tizen --profile SwormHarbor
================================================================================
`)
}

async function main() {
  // Prefer the VS Code extension's SDK when present (it owns the signing
  // profile), otherwise fall back to Tizen Studio. Never mix the two.
  const sdk = useTizenSdk()
  resolvedSdk = sdk
  if (sdk) {
    console.log(`[deploy:tizen] Using Tizen SDK: ${sdk.name} (${sdk.tizen})`)
  } else {
    ensureTizenInPath()
  }

  const rawArgs = process.argv.slice(2)
  if (rawArgs.includes("-h") || rawArgs.includes("--help")) {
    printHelp()
    return
  }

  // Parse arguments
  let cliTarget = null
  let profile = process.env.TIZEN_PROFILE ?? "SwormHarbor"
  let skipBuild = false
  let skipPackage = false
  let reinstall = false
  let launchOnly = false
  let uninstallOnly = false
  let launch = true
  let tailLogs = false

  for (let i = 0; i < rawArgs.length; i++) {
    const arg = rawArgs[i]
    if (arg === "-t" || arg === "--target" || arg === "-s" || arg === "--serial") {
      cliTarget = rawArgs[++i]
    } else if (arg.startsWith("--target=")) {
      cliTarget = arg.split("=")[1]
    } else if (arg.startsWith("--serial=")) {
      cliTarget = arg.split("=")[1]
    } else if (arg === "-p" || arg === "--profile") {
      profile = rawArgs[++i]
    } else if (arg.startsWith("--profile=")) {
      profile = arg.split("=")[1]
    } else if (arg === "--skip-build") {
      skipBuild = true
    } else if (arg === "--skip-package") {
      skipPackage = true
    } else if (arg === "--reinstall") {
      reinstall = true
    } else if (arg === "--launch-only") {
      launchOnly = true
    } else if (arg === "--uninstall-only") {
      uninstallOnly = true
    } else if (arg === "--no-launch") {
      launch = false
    } else if (arg === "--logs") {
      tailLogs = true
    }
  }

  const target = resolveTarget(cliTarget)

  // 1. Uninstall if requested
  if (uninstallOnly || reinstall) {
    console.log(`\n[deploy:tizen] Uninstalling ${PKG_ID} from ${target}...`)
    const uninst = runShell("tizen", ["uninstall", "-p", PKG_ID, "-s", target])
    if (uninstallOnly) {
      if (uninst.status === 0 || uninst.output.includes("not exist")) {
        console.log(`\n[deploy:tizen] App uninstalled successfully.`)
        return
      }
      process.exit(uninst.status)
    }
  }

  // 2. Launch only mode
  if (launchOnly) {
    console.log(`\n[deploy:tizen] Launching ${APP_ID} on ${target}...`)
    const launched = runShell("tizen", ["run", "-p", APP_ID, "-s", target])
    if (launched.status !== 0) {
      console.error(`\n[deploy:tizen] Failed to launch ${APP_ID}. Ensure the app is installed first.`)
      process.exit(1)
    }
    console.log(`\n[deploy:tizen] App launched on ${target}!`)
    if (tailLogs) followLogs(target)
    return
  }

  // 3. Build & Package
  if (!skipPackage) {
    console.log(`\n[deploy:tizen] Building and packaging WGT (profile: ${profile})...`)
    const pkgArgs = ["scripts/package-wgt.mjs"]
    if (skipBuild) pkgArgs.push("--skip-build")
    const prevProfile = process.env.TIZEN_PROFILE
    process.env.TIZEN_PROFILE = profile

    const pack = spawnSync(process.execPath, pkgArgs, {
      cwd: clientRoot,
      stdio: "inherit",
      env: process.env,
    })

    if (prevProfile) process.env.TIZEN_PROFILE = prevProfile
    else delete process.env.TIZEN_PROFILE

    if (pack.status !== 0) {
      console.error(`\n[deploy:tizen] Packaging failed.`)
      process.exit(pack.status ?? 1)
    }
  }

  // 4. Locate .wgt artifact
  const wgtName = findWgtFile()
  if (!wgtName) {
    console.error(`\n[deploy:tizen] Error: No .wgt package found in ${wgtDir}. Run "pnpm package:wgt" first.`)
    process.exit(1)
  }

  // 5. Install package onto device
  console.log(`\n[deploy:tizen] Installing ${wgtName} to ${target}...`)
  const install = runShell("tizen", ["install", "-s", target, "-n", wgtName, "--", wgtDir])

  if (install.status !== 0) {
    if (
      install.output.includes("Invalid certificate chain") ||
      install.output.includes("Check certificate error") ||
      install.output.includes("signature")
    ) {
      printCertErrorGuide(profile, target)
    } else {
      console.error(`\n[deploy:tizen] Failed to install application on ${target}.`)
    }
    process.exit(1)
  }

  console.log(`\n[deploy:tizen] Installation successful!`)

  // 6. Launch application
  if (launch) {
    console.log(`\n[deploy:tizen] Launching ${APP_ID} on ${target}...`)
    const launched = runShell("tizen", ["run", "-p", APP_ID, "-s", target])
    if (launched.status === 0) {
      console.log(`\n[deploy:tizen] App launched on ${target}!`)
    } else {
      console.warn(`\n[deploy:tizen] Warning: Run command exited with status ${launched.status}.`)
    }
  }

  // 7. Stream logs if requested
  if (tailLogs) {
    followLogs(target)
  }
}

function followLogs(target) {
  console.log(`\n[deploy:tizen] Following logs for ${APP_ID} (press Ctrl+C to stop)...`)
  const sdbBin = findBinary("sdb")
  const child = spawn(quote(sdbBin), ["-s", target, "dlog", "-v", "time"], {
    stdio: "inherit",
    shell: true,
    env: process.env,
  })
  child.on("close", () => process.exit(0))
}

main().catch((err) => {
  console.error(`\n[deploy:tizen] Unexpected error: ${err.message}`)
  process.exit(1)
})
