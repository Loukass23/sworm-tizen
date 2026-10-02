// @ts-nocheck
/**
 * Playwright D-pad smoke test for the SwormHarbor TV player chrome.
 *
 * This drives a **running** app over CDP (the Tizen Web Inspector / emulator
 * debug port, or any Chromium exposing `--remote-debugging-port`). It exercises
 * the Phase 3 overlay/back behaviour:
 *
 *   1. The transport autofocuses Play/Pause.
 *   2. Left/Right on the transport moves by geometry, not off the rail.
 *   3. Opening a panel traps the D-pad inside it (Back closes the panel, not
 *      playback).
 *   4. Back at the root never leaves playback; the Back chip asks to confirm.
 *
 * Usage:
 *   node scripts/player-smoke.mjs --cdp http://localhost:42731            # emulator / inspector
 *   node scripts/player-smoke.mjs --url http://localhost:5173 --headed    # local Vite dev server
 *
 * Exits non-zero on the first failed assertion so CI (or a human) can gate.
 */

import process from "node:process"

function arg(name, fallback = null) {
  const at = process.argv.indexOf(`--${name}`)
  return at >= 0 && process.argv[at + 1] ? process.argv[at + 1] : fallback
}

const cdpUrl = arg("cdp")
const pageUrl = arg("url")
const headed = process.argv.includes("--headed")

const failures = []
function check(label, ok) {
  const mark = ok ? "PASS" : "FAIL"
  console.log(`[${mark}] ${label}`)
  if (!ok) failures.push(label)
}

async function loadPlaywright() {
  try {
    return await import("playwright")
  } catch {
    try {
      return await import("playwright-core")
    } catch {
      console.error("playwright is not installed. `pnpm add -D playwright` in client/.")
      process.exit(2)
    }
  }
}

/** The currently-focused element's identifying attributes, via the DOM. */
async function focusedKey(page) {
  return page.evaluate(() => {
    const el = document.querySelector('[data-focused="true"]')
    if (!el) return null
    return {
      text: (el.textContent || "").trim(),
      ariaLabel: el.getAttribute("aria-label"),
    }
  })
}

async function press(page, key) {
  await page.keyboard.press(key)
  // One frame for the rAF-throttled focus move to settle.
  await page.waitForTimeout(120)
}

async function main() {
  const { chromium } = await loadPlaywright()

  let browser
  if (cdpUrl) {
    browser = await chromium.connectOverCDP(cdpUrl)
  } else {
    browser = await chromium.launch({ headless: !headed })
  }

  const context = browser.contexts()[0] ?? (await browser.newContext())
  const page = context.pages()[0] ?? (await context.newPage())

  if (pageUrl && !cdpUrl) {
    await page.goto(pageUrl, { waitUntil: "networkidle" })
  }

  console.log(`Connected. URL: ${page.url()}`)

  // Let the app paint the first grid.
  await page.waitForTimeout(1500)

  // --- 1. Enter the player from the first card --------------------------
  // The dashboard's first card is focusable; focus it and open its detail.
  await press(page, "ArrowDown")
  await press(page, "Enter")
  await page.waitForTimeout(1500) // detail view -> resolve
  // Play action on the detail screen.
  await press(page, "Enter")
  await page.waitForTimeout(3000) // player open + prepare

  const inPlayer = await page.evaluate(() => !!document.querySelector(".player"))
  check("player screen mounted", inPlayer)
  if (!inPlayer) {
    console.log("Could not reach the player — stopping smoke run.")
    await finish(browser)
    return
  }

  // --- 2. Transport autofocus is Play/Pause -----------------------------
  await press(page, "ArrowDown") // reveal/wake the OSD
  await page.waitForTimeout(400)
  const focus = await focusedKey(page)
  check(
    "transport autofocuses Play/Pause",
    !!focus && (focus.ariaLabel === "Play" || focus.ariaLabel === "Pause"),
  )

  // --- 3. Open the Streams panel and trap the D-pad ---------------------
  const streamsReached = await moveToLabel(page, "Streams", 6)
  check("Streams chip reachable by D-pad", streamsReached)
  if (streamsReached) {
    await press(page, "Enter")
    await page.waitForTimeout(1200)
    const panelOpen = await page.evaluate(
      () => !!document.querySelector(".player__panel--streams"),
    )
    check("Streams panel opens", panelOpen)

    // Back must close the panel, not leave playback.
    await press(page, "Escape")
    await page.waitForTimeout(300)
    const panelClosed = await page.evaluate(
      () => !document.querySelector(".player__panel--streams"),
    )
    const stillInPlayer = await page.evaluate(() => !!document.querySelector(".player"))
    check("Back closes the Streams panel", panelClosed)
    check("closing the panel does not leave playback", stillInPlayer)
  }

  // --- 4. Bare Back never exits; the Back chip confirms -----------------
  await press(page, "Escape")
  await page.waitForTimeout(300)
  const afterBareBack = await page.evaluate(() => ({
    inPlayer: !!document.querySelector(".player"),
    confirm: !!document.querySelector(".dialog-scrim"),
  }))
  check("bare Back does not exit playback", afterBareBack.inPlayer && !afterBareBack.confirm)

  const backReached = await moveToLabel(page, "Back", 6)
  check("Back chip reachable by D-pad", backReached)
  if (backReached) {
    await press(page, "Enter")
    await page.waitForTimeout(400)
    const confirmOpen = await page.evaluate(() => !!document.querySelector(".dialog-scrim"))
    check("Back chip opens the leave confirmation", confirmOpen)
  }

  await finish(browser)
}

/**
 * Move the D-pad until the focused element's label matches `label`, searching
 * up to `steps` times across both axes. Returns whether it was reached.
 */
async function moveToLabel(page, label, steps) {
  for (let i = 0; i < steps; i += 1) {
    const current = await focusedKey(page)
    if (
      current &&
      (current.ariaLabel === label || current.text === label || current.text?.includes(label))
    ) {
      return true
    }
    await press(page, i % 2 === 0 ? "ArrowRight" : "ArrowDown")
  }
  const last = await focusedKey(page)
  return (
    !!last && (last.ariaLabel === label || last.text === label || last.text?.includes(label))
  )
}

async function finish(browser) {
  await browser.close().catch(() => undefined)
  if (failures.length > 0) {
    console.error(`\n${failures.length} check(s) failed:\n - ${failures.join("\n - ")}`)
    process.exit(1)
  }
  console.log("\nAll player smoke checks passed.")
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
