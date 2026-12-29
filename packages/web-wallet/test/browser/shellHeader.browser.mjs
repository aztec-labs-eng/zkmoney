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

// The phone header's glass against the page sliding under it, through real layout, which jsdom cannot check
// (ZKM-2162). Setting scrollTop fires the same scroll events a swipe does.
const HOME = "/?demo=fresh&flowFixture=success&savingsFixture=funded"
// The first load of a fresh checkout, which waits for Vite to bundle the dependencies.
const WARM_TIMEOUT = 240_000
// Any later load: Vite serves the wallet's two thousand modules one by one, 20 seconds' work on CI's two CPUs.
const LOAD_TIMEOUT = 60_000

let server, browser, base
const repo = path.resolve(walletDir, "../..")
before(
  async () => {
    const chromium = loadChromium(repo, process.env.PLAYWRIGHT_BROWSERS_PATH)
    const started = await startCaptureServer(Number(process.env.SHELL_HEADER_PORT ?? 5493))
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

/** A phone's browser, allowed the wallet's own origin. */
async function phone({ width, height }) {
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
  return context
}

/**
 * Loads Home once, so that the tests' loads find Vite's dependencies bundled. A fresh checkout has no Vite cache:
 * the server bundles the dependencies during the first load and holds the page's requests until it has, which can
 * take two minutes on CI's two CPUs. The capture guard fails a request held for 30 seconds, which leaves the page
 * on its loading screen, so this page only refuses other origins.
 */
async function warm() {
  const context = await phone({ width: 402, height: 500 })
  try {
    await context.route(
      (url) => url.origin !== base.origin,
      (route) => route.abort("blockedbyclient"),
    )
    const page = await context.newPage()
    page.setDefaultTimeout(WARM_TIMEOUT)
    await page.goto(`${base.origin}${HOME}`, { waitUntil: "domcontentloaded" })
    await page.locator(".ww-shell-header + *").waitFor({ state: "visible" })
  } finally {
    await context.close()
  }
}

/** Phone Home on the demo fixtures, in `theme`. */
async function home({ width, height, theme }, report) {
  const context = await phone({ width, height })
  await installCaptureGuard(context, base, report)
  // The saved theme index.html applies before first paint, on the wallet's origin: the blank page before it has no
  // storage.
  await context.addInitScript(
    ([origin, saved]) => {
      if (location.origin === origin) localStorage.setItem("webwallet.theme", saved)
    },
    [base.origin, theme],
  )
  const page = await context.newPage()
  page.setDefaultTimeout(20_000)
  await page.goto(`${base.origin}${HOME}`, { waitUntil: "domcontentloaded", timeout: LOAD_TIMEOUT })
  await page.locator(".ww-shell-header + *").waitFor({ state: "visible", timeout: LOAD_TIMEOUT })
  return { context, page }
}

/**
 * Scrolls the page to `top` and, once the scroll has landed and any fade has run, reads how far the page has slid
 * under the header (negative while it is still below it) and the glass the header shows.
 */
const scrollTo = (page, top) =>
  page.evaluate(async (top) => {
    const main = document.querySelector("main.ww-main")
    const header = document.querySelector(".ww-shell-header")
    main.scrollTop = top
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
    // Only the glass's own fade: the bell's ring inside the header spins forever.
    await Promise.all(
      header
        .getAnimations({ subtree: true })
        .filter(({ effect }) => effect?.target === header && effect.pseudoElement === "::before")
        .map((animation) => animation.finished.catch(() => {})),
    )
    const glass = getComputedStyle(header, "::before")
    return {
      top: main.scrollTop,
      height: main.scrollHeight,
      max: main.scrollHeight - main.clientHeight,
      under:
        header.getBoundingClientRect().bottom -
        header.nextElementSibling.getBoundingClientRect().top,
      opacity: Number(glass.opacity),
      color: glass.backgroundColor,
    }
  }, top)

/**
 * The relative luminance of a computed `rgb()`, `rgba()` or `color(srgb …)` color, from 0 (black)
 * to 1 (white). A `color-mix()` computes to `color(srgb …)`, whose channels run from 0 to 1.
 */
function luminance(color) {
  const scale = color.startsWith("color(srgb") ? 1 : 255
  const [r, g, b] = color
    .match(/[\d.]+/g)
    .slice(0, 3)
    .map((c) => {
      const s = Number(c) / scale
      return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
    })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

test(
  "on a phone Home a little taller than the screen, a swipe that slides nothing under the header leaves it clear",
  { timeout: 120_000 },
  async () => {
    const report = {}
    const { context, page } = await home({ width: 402, height: 400, theme: "light" }, report)
    try {
      // The reported Home was 34px taller than its screen (ZKM-2162), so the screen is sized to that whatever
      // Home's height: Home is 738px tall today, so the screen is 704px.
      const { height } = await scrollTo(page, 0)
      await page.setViewportSize({ width: 402, height: height - 34 })
      const rest = await scrollTo(page, 0)
      assert.equal(rest.max, 34, `Home scrolls 34px at 402x${height - 34}`)
      for (const top of [0, 4, 8, 9, 12, 16, 20, 24, 28, 32, 34, 0]) {
        const at = await scrollTo(page, top)
        if (at.under <= 0)
          assert.equal(at.opacity, 0, `at scrollTop ${at.top}, ${-at.under}px clear of the header`)
      }
      assert.deepEqual(verificationErrors(report), [])
    } finally {
      await context.close()
    }
  },
)

test(
  "the glass follows the page under the header, in the theme's own colors",
  { timeout: 120_000 },
  async () => {
    for (const [theme, pale] of [
      ["light", true],
      ["dark", false],
    ]) {
      const report = {}
      const { context, page } = await home({ width: 402, height: 500, theme }, report)
      try {
        const rest = await scrollTo(page, 0)
        const slight = await scrollTo(page, 4 - rest.under)
        assert.ok(
          slight.under > 0 && slight.under < 8,
          `${theme}: the page ${slight.under}px under the header`,
        )
        assert.ok(
          slight.opacity > 0 && slight.opacity < 1,
          `${theme}: a sliver under it shows part of the glass: ${slight.opacity}`,
        )
        const end = await scrollTo(page, rest.max)
        assert.ok(end.under > 100, `${theme}: the page ${end.under}px under the header`)
        assert.equal(end.opacity, 1, `${theme}: the whole glass over a page well under it`)
        assert.equal(luminance(end.color) > 0.5, pale, `${theme}: the glass is ${end.color}`)
        assert.deepEqual(verificationErrors(report), [])
      } finally {
        await context.close()
      }
    }
  },
)
