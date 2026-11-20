import assert from "node:assert/strict"
import { after, before, test } from "node:test"
import path from "node:path"
import { startCaptureServer, walletDir } from "../../scripts/ui-capture/server.mjs"
import {
  installCaptureGuard,
  loadChromium,
  localBaseUrl,
  verificationErrors,
} from "../../scripts/ui-capture/capture-support.mjs"

// An installed app has no reload button, so pulling the page down past its top reloads it. The pull is touch
// input through real layout and scrolling, which jsdom cannot check.
const REQUESTS = "/requests?demo=fresh&flowFixture=success&savingsFixture=funded"
const HOME = "/?demo=activity"
const CONTACTS = "/contacts?demo=fresh"
// The first load of a fresh checkout, which waits for Vite to bundle the dependencies.
const WARM_TIMEOUT = 240_000
// Any later load: Vite serves the wallet's two thousand modules one by one, 20 seconds' work on CI's two CPUs.
const LOAD_TIMEOUT = 60_000
const INDICATOR = "[data-testid='pull-to-refresh']"

let server, browser, base
const repo = path.resolve(walletDir, "../..")
before(
  async () => {
    const chromium = loadChromium(repo, process.env.PLAYWRIGHT_BROWSERS_PATH)
    const started = await startCaptureServer(Number(process.env.PULL_TO_REFRESH_PORT ?? 5491))
    server = started.server
    base = localBaseUrl(started.origin)
    browser = await chromium.launch({ headless: true, args: ["--disable-dev-shm-usage"] })
    await warm()
  },
  { timeout: 300_000 },
)
after(async () => {
  try {
    await browser?.close()
  } finally {
    await server?.close()
  }
})

/**
 * A phone's browser, allowed the wallet's own origin. `installed` makes it the app added to the Home Screen:
 * Chromium cannot emulate `display-mode`, so the page's query for it answers as the installed app's would.
 */
async function phone({ width, height, installed }) {
  const context = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: 1,
    hasTouch: true,
    isMobile: true,
    serviceWorkers: "block",
    locale: "en-US",
    timezoneId: "UTC",
  })
  await context.grantPermissions(["local-network-access"], { origin: base.origin })
  if (installed)
    await context.addInitScript(() => {
      const query = window.matchMedia.bind(window)
      window.matchMedia = (media) => query(media === "(display-mode: standalone)" ? "all" : media)
    })
  return context
}

/** Loads the wallet once, so that the tests' loads find Vite's dependencies bundled. */
async function warm() {
  const context = await phone({ width: 402, height: 874 })
  try {
    await context.route(
      (url) => url.origin !== base.origin,
      (route) => route.abort("blockedbyclient"),
    )
    const page = await context.newPage()
    page.setDefaultTimeout(WARM_TIMEOUT)
    await page.goto(`${base.origin}${REQUESTS}`, { waitUntil: "domcontentloaded" })
    await page.locator(".ww-shell-header + *").waitFor({ state: "visible" })
  } finally {
    await context.close()
  }
}

/** `route` on a phone, marked so that a reload shows: the mark goes with the page it was set on. */
async function open(
  route,
  { width = 402, height = 874, installed = true, ready = ".ww-shell-header + *" },
  report,
) {
  const context = await phone({ width, height, installed })
  await installCaptureGuard(context, base, report)
  const page = await context.newPage()
  page.setDefaultTimeout(20_000)
  await page.goto(`${base.origin}${route}`, {
    waitUntil: "domcontentloaded",
    timeout: LOAD_TIMEOUT,
  })
  await page.locator(ready).waitFor({ state: "visible", timeout: LOAD_TIMEOUT })
  await page.evaluate(() => (window.__notReloaded = true))
  const cdp = await context.newCDPSession(page)
  return { context, page, cdp }
}

/** Puts one finger down at (`x`, `y`). */
const press = (cdp, y, x = 201) =>
  cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] })

/** Moves the finger that is down from `from` to `to`, 10px at a time along the larger of the two distances. */
async function moveTo(cdp, from, to) {
  const steps = Math.max(Math.abs(to.x - from.x), Math.abs(to.y - from.y)) / 10
  for (let i = 1; i <= steps; i++) {
    const at = {
      x: from.x + ((to.x - from.x) * i) / steps,
      y: from.y + ((to.y - from.y) * i) / steps,
    }
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [at] })
  }
}

/** Puts a finger down at (201, `from`) and drags it `by` pixels down the screen, without lifting it. */
async function drag(cdp, from, by) {
  await press(cdp, from)
  await moveTo(cdp, { x: 201, y: from }, { x: 201, y: from + by })
}

const lift = (cdp) => cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] })
const reloaded = async (page) => !(await page.evaluate(() => window.__notReloaded))
/** How far the indicator's circle has slid out of the box it slides from, and whether all of it shows. */
const shown = (page) =>
  page.locator(INDICATOR).evaluate(async (box) => {
    // The last touch input lands on the next frame.
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
    const edge = box.getBoundingClientRect()
    const circle = box.querySelector(".zkm-glass-circle").getBoundingClientRect()
    return {
      out: circle.bottom - edge.top,
      whole: circle.top >= edge.top && circle.bottom <= edge.bottom,
    }
  })
const opacity = (page) =>
  page.locator(INDICATOR).evaluate((el) => Number(getComputedStyle(el.firstElementChild).opacity))

test(
  "in the installed app, a pull down past the page's top reloads the wallet",
  { timeout: 120_000 },
  async () => {
    const report = {}
    const { context, page, cdp } = await open(REQUESTS, {}, report)
    try {
      await drag(cdp, 300, 80)
      const partway = await opacity(page)
      assert.ok(
        partway > 0 && partway < 1,
        `a pull short of reloading shows part of the indicator: ${partway}`,
      )
      const header = await page
        .locator(".ww-shell-header")
        .evaluate((el) => el.getBoundingClientRect().bottom)
      const below = await page.locator(INDICATOR).evaluate((el) => el.getBoundingClientRect().top)
      assert.equal(below, header, "the indicator slides out from under the header")
      assert.deepEqual(
        await shown(page),
        { out: 40, whole: true },
        "an 80px pull slides the whole circle 40px out",
      )
      await moveTo(cdp, { x: 201, y: 380 }, { x: 201, y: 500 })
      assert.equal(await opacity(page), 1)
      assert.deepEqual(
        await shown(page),
        { out: 100, whole: true },
        "a 200px pull slides it 100px out",
      )
      const load = page.waitForEvent("load", { timeout: LOAD_TIMEOUT })
      await lift(cdp)
      await load
      assert.equal(await reloaded(page), true)
      assert.deepEqual(verificationErrors(report), [])
    } finally {
      await context.close()
    }
  },
)

test(
  "on a page that draws its own header, the indicator slides out from under that header",
  { timeout: 120_000 },
  async () => {
    const report = {}
    const { context, page, cdp } = await open(CONTACTS, { ready: ".ww-contacts__head" }, report)
    try {
      assert.equal(
        await page.locator(".ww-shell-header").count(),
        0,
        "Contacts draws its own header",
      )
      await drag(cdp, 400, 80)
      const header = await page
        .locator(".ww-contacts__head")
        .evaluate((el) => el.getBoundingClientRect().bottom)
      const below = await page.locator(INDICATOR).evaluate((el) => el.getBoundingClientRect().top)
      assert.equal(below, header, "the indicator slides out from under the page's header")
      assert.deepEqual(await shown(page), { out: 40, whole: true })
      await lift(cdp)
      await page.locator(INDICATOR).waitFor({ state: "detached" })
      assert.equal(await reloaded(page), false)
      assert.deepEqual(verificationErrors(report), [])
    } finally {
      await context.close()
    }
  },
)

test(
  "a pull let go short of reloading settles back and leaves the page as it was",
  { timeout: 120_000 },
  async () => {
    const report = {}
    const { context, page, cdp } = await open(REQUESTS, {}, report)
    try {
      await drag(cdp, 300, 100)
      await page.locator(INDICATOR).waitFor({ state: "attached" })
      await lift(cdp)
      await page.locator(INDICATOR).waitFor({ state: "detached" })
      await page.waitForTimeout(1000)
      assert.equal(await reloaded(page), false)
      assert.deepEqual(verificationErrors(report), [])
    } finally {
      await context.close()
    }
  },
)

test(
  "a second finger ends the pull without reloading, and the indicator goes",
  { timeout: 120_000 },
  async () => {
    const report = {}
    const { context, page, cdp } = await open(REQUESTS, {}, report)
    try {
      await drag(cdp, 300, 200)
      await page.locator(INDICATOR).waitFor({ state: "attached" })
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchStart",
        touchPoints: [
          { x: 201, y: 500, id: 0 },
          { x: 100, y: 600, id: 1 },
        ],
      })
      await lift(cdp)
      await page.locator(INDICATOR).waitFor({ state: "detached" })
      await page.waitForTimeout(1000)
      assert.equal(await reloaded(page), false)
      assert.deepEqual(verificationErrors(report), [])
    } finally {
      await context.close()
    }
  },
)

test("a sideways swipe at the page's top is not a pull", { timeout: 120_000 }, async () => {
  const report = {}
  const { context, page, cdp } = await open(REQUESTS, {}, report)
  try {
    await press(cdp, 500, 60)
    await moveTo(cdp, { x: 60, y: 500 }, { x: 340, y: 560 })
    await moveTo(cdp, { x: 340, y: 560 }, { x: 340, y: 760 })
    assert.equal(await page.locator(INDICATOR).count(), 0)
    await lift(cdp)
    await page.waitForTimeout(1000)
    assert.equal(await reloaded(page), false)
    assert.deepEqual(verificationErrors(report), [])
  } finally {
    await context.close()
  }
})

test(
  "in a browser tab, the browser keeps its own reload and the pull does nothing",
  { timeout: 120_000 },
  async () => {
    const report = {}
    const { context, page, cdp } = await open(REQUESTS, { installed: false }, report)
    try {
      await drag(cdp, 300, 240)
      assert.equal(await page.locator(INDICATOR).count(), 0)
      await lift(cdp)
      await page.waitForTimeout(1000)
      assert.equal(await reloaded(page), false)
      assert.deepEqual(verificationErrors(report), [])
    } finally {
      await context.close()
    }
  },
)

test(
  "on a page scrolled down, the same pull scrolls it back up instead",
  { timeout: 120_000 },
  async () => {
    const report = {}
    const { context, page, cdp } = await open(HOME, { height: 600 }, report)
    try {
      const top = await page.evaluate(() => {
        const main = document.querySelector("main.ww-main")
        main.scrollTop = 300
        return main.scrollTop
      })
      assert.equal(top, 300, "Home scrolls 300px at 402x600")
      await drag(cdp, 200, 240)
      const scrolled = await page.evaluate(() => document.querySelector("main.ww-main").scrollTop)
      assert.ok(scrolled < top, `the pull scrolled the page from ${top}px to ${scrolled}px`)
      assert.equal(await page.locator(INDICATOR).count(), 0)
      await lift(cdp)
      await page.waitForTimeout(1000)
      assert.equal(await reloaded(page), false)
      assert.deepEqual(verificationErrors(report), [])
    } finally {
      await context.close()
    }
  },
)
