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

// An open sheet stops the page behind it scrolling, which hides the page's scroll bar. Where the bar takes room, as on
// Windows and Linux, the page behind must not widen into it (ZKM-2181). Playwright hides scroll bars in headless
// Chromium, so this browser keeps them.
const SAVINGS = "/savings?demo=fresh&flowFixture=success&savingsFixture=vaults"
// The first load of a fresh checkout, which waits for Vite to bundle the dependencies.
const WARM_TIMEOUT = 240_000
// Any later load: Vite serves the wallet's two thousand modules one by one, 20 seconds' work on CI's two CPUs.
const LOAD_TIMEOUT = 60_000

let server, browser, base
const repo = path.resolve(walletDir, "../..")
before(
  async () => {
    const chromium = loadChromium(repo, process.env.PLAYWRIGHT_BROWSERS_PATH)
    const started = await startCaptureServer(Number(process.env.SHEET_SCROLL_LOCK_PORT ?? 5492))
    server = started.server
    base = localBaseUrl(started.origin)
    browser = await chromium.launch({
      headless: true,
      args: ["--disable-dev-shm-usage"],
      ignoreDefaultArgs: ["--hide-scrollbars"],
    })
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

/** A desktop browser at `width` x `height`, allowed the wallet's own origin. */
async function desktop({ width, height }) {
  const context = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: 1,
    serviceWorkers: "block",
    locale: "en-US",
    timezoneId: "UTC",
  })
  await context.grantPermissions(["local-network-access"], { origin: base.origin })
  return context
}

/**
 * Loads Savings once, so that the tests' loads find Vite's dependencies bundled. A fresh checkout has no Vite cache:
 * the server bundles the dependencies during the first load and holds the page's requests until it has, which can
 * take two minutes on CI's two CPUs. The capture guard fails a request held for 30 seconds, which leaves the page
 * on its loading screen, so this page only refuses other origins.
 */
async function warm() {
  const context = await desktop({ width: 1280, height: 832 })
  try {
    await context.route(
      (url) => url.origin !== base.origin,
      (route) => route.abort("blockedbyclient"),
    )
    const page = await context.newPage()
    page.setDefaultTimeout(WARM_TIMEOUT)
    await page.goto(`${base.origin}${SAVINGS}`, { waitUntil: "domcontentloaded" })
    await page.getByTestId("savings-balance").waitFor({ state: "visible" })
  } finally {
    await context.close()
  }
}

/** Where the page's scroller and two parts of the page behind the sheet sit, once the frame has laid out. */
const layout = (page) =>
  page.evaluate(async () => {
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
    const main = document.querySelector("main.ww-main")
    const box = (selector) => {
      const { x, width } = document.querySelector(selector).getBoundingClientRect()
      return { x, width }
    }
    return {
      overflow: getComputedStyle(main).overflowY,
      scrolls: main.scrollHeight > main.clientHeight,
      bar: main.offsetWidth - main.clientWidth,
      header: box(".ww-shell-header"),
      balance: box("[data-testid=savings-balance]"),
    }
  })

test(
  "opening Add to Savings on a Savings page that scrolls leaves the page behind where it was",
  { timeout: 180_000 },
  async () => {
    for (const viewport of [
      { width: 1280, height: 832 },
      { width: 900, height: 700 },
    ]) {
      const size = `${viewport.width}x${viewport.height}`
      const report = {}
      const context = await desktop(viewport)
      try {
        await installCaptureGuard(context, base, report)
        const page = await context.newPage()
        page.setDefaultTimeout(20_000)
        await page.goto(`${base.origin}${SAVINGS}`, {
          waitUntil: "domcontentloaded",
          timeout: LOAD_TIMEOUT,
        })
        await page
          .getByTestId("savings-balance")
          .waitFor({ state: "visible", timeout: LOAD_TIMEOUT })
        const shut = await layout(page)
        assert.ok(shut.scrolls, `${size}: Savings is taller than the screen`)
        assert.ok(shut.bar > 0, `${size}: this Chromium draws a scroll bar that takes room`)

        await page.getByRole("button", { name: "Add to Savings", exact: true }).click()
        await page.locator("dialog.ww-modal-overlay[open]").waitFor()
        const open = await layout(page)
        assert.equal(open.overflow, "hidden", `${size}: the sheet stops the page scrolling`)
        assert.deepEqual(
          { header: open.header, balance: open.balance },
          { header: shut.header, balance: shut.balance },
          `${size}: the page behind the sheet keeps its place and width`,
        )
        assert.deepEqual(verificationErrors(report), [])
      } finally {
        await context.close()
      }
    }
  },
)
