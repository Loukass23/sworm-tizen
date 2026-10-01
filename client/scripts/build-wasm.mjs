import { spawnSync } from "node:child_process"
import { copyFileSync, mkdirSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, "../..")
const crate = resolve(root, "modules/rank-wasm")
const wasm = resolve(root, "target/wasm32-unknown-unknown/release/swormharbor_rank_wasm.wasm")
const destDir = resolve(here, "../src/wasm")
const dest = resolve(destDir, "rank.wasm")

const result = spawnSync(
  "cargo",
  ["build", "--release", "--target", "wasm32-unknown-unknown", "--manifest-path", `${crate}/Cargo.toml`],
  { stdio: "inherit", shell: true },
)
if (result.status !== 0) process.exit(result.status ?? 1)

mkdirSync(destDir, { recursive: true })
copyFileSync(wasm, dest)
console.log(`[build-wasm] ${wasm} -> ${dest}`)
