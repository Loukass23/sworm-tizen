// @ts-nocheck
/**
 * Tizen TV Web Inspector smoke test (raw CDP, no Playwright dependency).
 *
 * The TV's Chrome 120 build does not support browser-level CDP, so Playwright's
 * `connectOverCDP` cannot attach. This drives the **page** target directly over
 * its `webSocketDebuggerUrl` — which is what the Tizen Web Inspector exposes.
 *
 * Prerequisite: an sdb port-forward to the inspector port, e.g.
 *   sdb -s <TV_IP>:26101 forward tcp:35503 tcp:35503
 * then discover the page ws URL from http://127.0.0.1:35503/json/list.
 *
 * Usage: node scripts/tv-smoke.mjs [--port 35503]
 */

import http from "node:http"
import process from "node:process"
import { WebSocket } from "ws"

function arg(name, fallback) {
  const at = process.argv.indexOf(`--${name}`)
  return at >= 0 && process.argv[at + 1] ? process.argv[at + 1] : fallback
}

const PORT = Number(arg("port", "35503"))

function getJson(url) {
  return new Promise((resolve, reject) => {
    http
      .get(url, (res) => {
        let d = ""
        res.on("data", (c) => (d += c))
        res.on("end", () => {
          try {
            resolve(JSON.parse(d))
          } catch (e) {
            reject(e)
          }
        })
      })
      .on("error", reject)
  })
}

/** Minimal request/response CDP client over a page target. */
class Cdp {
  constructor(ws) {
    this.ws = ws
    this.id = 0
    this.pending = new Map()
    ws.on("message", (data) => {
      const msg = JSON.parse(data.toString())
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id)
        this.pending.delete(msg.id)
        msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result)
      }
    })
  }
  send(method, params = {}, timeoutMs = 20000) {
    const id = ++this.id
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      this.ws.send(JSON.stringify({ id, method, params }))
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id)
          reject(new Error(`timeout: ${method}`))
        }
      }, timeoutMs)
    })
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const failures = []
function check(label, ok) {
  console.log(`[${ok ? "PASS" : "FAIL"}] ${label}`)
  if (!ok) failures.push(label)
}

async function evalJs(cdp, expression) {
  const res = await cdp.send("Runtime.evaluate", {
    expression,
    returnByValue: true,
    awaitPromise: true,
  })
  if (res.exceptionDetails) throw new Error(res.exceptionDetails.text)
  return res.result.value
}

const FOCUSED = `(() => {
  const el = document.querySelector('[data-focused="true"]');
  if (!el) return null;
  return { ariaLabel: el.getAttribute('aria-label'), text: (el.textContent||'').trim().slice(0,40) };
})()`

async function pressKey(cdp, key) {
  const code = { ArrowLeft: 37, ArrowRight: 39, ArrowUp: 38, ArrowDown: 40, Enter: 13, Escape: 27 }[key]
  const keyName = { ArrowLeft: "Left", ArrowRight: "Right", ArrowUp: "Up", ArrowDown: "Down", Enter: "Enter", Escape: "Escape" }[key]
  await cdp.send("Input.dispatchKeyEvent", {
    type: "rawKeyDown",
    windowsVirtualKeyCode: code,
    nativeVirtualKeyCode: code,
    key,
    code: key,
    text: key === "Enter" ? "\r" : undefined,
  })
  await cdp.send("Input.dispatchKeyEvent", {
    type: "keyUp",
    windowsVirtualKeyCode: code,
    nativeVirtualKeyCode: code,
    key,
    code: key,
  })
  void keyName
  await sleep(250)
}

/** Move with the D-pad until the focused element matches `label`. */
async function moveToLabel(cdp, label, steps) {
  for (let i = 0; i < steps; i += 1) {
    const f = await evalJs(cdp, FOCUSED)
    if (f && (f.ariaLabel === label || f.text === label || (f.text || "").includes(label))) return true
    await pressKey(cdp, i % 2 === 0 ? "ArrowRight" : "ArrowDown")
  }
  const f = await evalJs(cdp, FOCUSED)
  return !!f && (f.ariaLabel === label || f.text === label || (f.text || "").includes(label))
}

async function main() {
  const list = await getJson(`http://127.0.0.1:${PORT}/json/list`)
  const page = list.find((t) => t.type === "page" && t.url.includes("index.html")) || list.find((t) => t.type === "page")
  if (!page) throw new Error("no page target found")

  const ws = new WebSocket(page.webSocketDebuggerUrl, { perMessageDeflate: false })
  await new Promise((resolve, reject) => {
    ws.on("open", resolve)
    ws.on("error", reject)
  })
  const cdp = new Cdp(ws)
  await cdp.send("Runtime.enable")
  await cdp.send("Page.enable")

  console.log(`Attached to: ${page.title || page.url}`)

  // Collect any runtime errors the app emits while we drive it.
  const consoleErrors = []
  ws.on("message", (data) => {
    const m = JSON.parse(data.toString())
    if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error") {
      consoleErrors.push(m.params.args.map((a) => a.value ?? a.description).join(" "))
    }
    if (m.method === "Runtime.exceptionThrown") {
      consoleErrors.push(m.params.exceptionDetails.text)
    }
  })

  const initial = await evalJs(cdp, `(() => ({
    home: !!document.querySelector('.home, .catalog-room, .hero'),
    room: (document.querySelector('.roomnav__chip[data-focused="true"]')?.getAttribute('aria-label'))
      || (document.querySelector('.settings, .home') ? (document.querySelector('.settings') ? 'settings' : 'home') : 'unknown'),
    rootChildren: document.getElementById('root')?.children.length ?? -1,
    title: document.title,
  }))()`)
  console.log("initial:", JSON.stringify(initial))

  // --- 0. Navigate to Home so there is a catalog grid to open -------------
  // The app may boot into any room (Settings is persisted). Walk back to Home
  // by focusing the Home dock chip directly.
  const movedHome = await evalJs(cdp, `(() => {
    const chips = Array.from(document.querySelectorAll('.roomnav__chip'));
    const home = chips.find(c => (c.textContent||'').trim() === 'Home');
    if (!home) return false;
    home.click();
    return true;
  })()`)
  void movedHome
  await sleep(1500)

  // Land focus on the first catalog card.
  await evalJs(cdp, `(() => {
    const card = document.querySelector('.card');
    if (card) card.focus?.();
    return !!card;
  })()`)
  await sleep(300)

  // --- 1. Enter the player ------------------------------------------------
  await pressKey(cdp, "ArrowDown")
  await pressKey(cdp, "Enter")
  await sleep(2500)
  let inPlayer = await evalJs(cdp, `!!document.querySelector('.player')`)
  if (!inPlayer) {
    // detail screen: press Play
    await pressKey(cdp, "Enter")
    await sleep(5000)
    inPlayer = await evalJs(cdp, `!!document.querySelector('.player')`)
  }
  check("player screen mounted", inPlayer)
  if (!inPlayer) {
    console.log("Could not reach the player on this title — checks below skipped.")
    await finish(ws, consoleErrors)
    return
  }

  // --- 2. Transport autofocus = Play/Pause --------------------------------
  await sleep(600)
  const focus = await evalJs(cdp, FOCUSED)
  check(
    "transport autofocuses Play/Pause",
    !!focus && (focus.ariaLabel === "Play" || focus.ariaLabel === "Pause"),
  )

  const chrome = await evalJs(cdp, `(() => ({
    transport: !!document.querySelector('.player__transport'),
    rail: !!document.querySelector('.player__rail'),
    primary: !!document.querySelector('.player__round--primary'),
    chips: document.querySelectorAll('.player__chip').length,
  }))()`)
  console.log("chrome:", JSON.stringify(chrome))
  check("Harbor-style transport row renders", chrome.transport && chrome.primary)
  check("rail chips render (Back/Streams/Audio/Info)", chrome.rail && chrome.chips >= 3)

  // --- 3. Streams panel traps focus; Back closes only the panel -----------
  const reached = await moveToLabel(cdp, "Streams", 6)
  check("Streams chip reachable by D-pad", reached)
  if (reached) {
    await pressKey(cdp, "Enter")
    await sleep(1500)
    const open = await evalJs(cdp, `!!document.querySelector('.player__panel--streams')`)
    check("Streams panel opens", open)
    if (open) {
      // D-pad must stay trapped inside the panel.
      await pressKey(cdp, "ArrowDown")
      const trapped = await evalJs(
        cdp,
        `!!document.querySelector('.player__panel--streams [data-focused="true"]')`,
      )
      check("focus stays trapped inside the Streams panel", trapped)
      await pressKey(cdp, "Escape")
      await sleep(400)
      const closed = await evalJs(
        cdp,
        `!document.querySelector('.player__panel--streams') && !!document.querySelector('.player')`,
      )
      check("Back closes the panel without leaving playback", closed)
    }
  }

  // --- 4. Bare Back does not exit; Back chip confirms ---------------------
  await pressKey(cdp, "Escape")
  await sleep(400)
  const afterBare = await evalJs(
    cdp,
    `({ inPlayer: !!document.querySelector('.player'), confirm: !!document.querySelector('.dialog-scrim') })`,
  )
  check("bare Back does not exit playback", afterBare.inPlayer && !afterBare.confirm)

  const backReached = await moveToLabel(cdp, "Back", 6)
  check("Back chip reachable by D-pad", backReached)
  if (backReached) {
    await pressKey(cdp, "Enter")
    await sleep(500)
    const confirm = await evalJs(
      cdp,
      `(() => {
        const scrim = document.querySelector('.dialog-scrim');
        return { open: !!scrim, title: scrim ? scrim.innerText.replace(/\\s+/g,' ').trim().slice(0,60) : null };
      })()`,
    )
    check("Back chip opens the leave confirmation", confirm.open)
    if (confirm.open) console.log("   dialog:", confirm.title)
  }

  await finish(ws, consoleErrors)
}

async function finish(ws, consoleErrors) {
  if (consoleErrors.length) {
    console.log(`\nRuntime errors seen (${consoleErrors.length}):`)
    for (const e of consoleErrors.slice(0, 10)) console.log("  -", e)
  } else {
    console.log("\nNo runtime console errors during the run.")
  }
  ws.close()
  if (failures.length) {
    console.error(`\n${failures.length} check(s) failed:\n - ${failures.join("\n - ")}`)
    process.exit(1)
  }
  console.log("\nAll TV smoke checks passed.")
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
