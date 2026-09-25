import assert from "node:assert/strict"
import { before, after, test } from "node:test"
import { existsSync } from "node:fs"
import { mkdtemp, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { createServer } from "vite"

// The landing and waitlist screens on short viewports: the document scrolls to every action, the
// header never covers the content, and the roomy viewports still fit without scrolling (ULT-1025).
const campaignDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..")
const output = await mkdtemp(path.join(tmpdir(), "campaign-screens-"))
let server, browser, origin

before(async () => {
  const require = createRequire(path.join(campaignDir, "package.json"))
  const { chromium } = require("@playwright/test")
  if (!existsSync(chromium.executablePath())) {
    throw new Error(`Expected Chromium at ${chromium.executablePath()}. Check PLAYWRIGHT_BROWSERS_PATH.`)
  }
  const port = Number(process.env.SCREEN_OVERFLOW_PORT ?? 5493)
  origin = `http://127.0.0.1:${port}`
  server = await createServer({
    root: campaignDir,
    configFile: path.join(campaignDir, "vite.config.ts"),
    logLevel: "warn",
    server: { host: "127.0.0.1", port, strictPort: true, open: false },
  })
  await server.listen()
  browser = await chromium.launch({ headless: true, args: ["--disable-dev-shm-usage"] })
}, { timeout: 120_000 })
after(async () => {
  try { await browser?.close() } finally { await server?.close() }
  console.info(`Campaign screen evidence: ${output}`)
})

// Dev screen jumps render the placeholder identity with no session; the API answers here are
// canned, and every other origin (metrics) gets an empty reply.
async function isolate(context, report) {
  context.on("page", (page) => {
    page.on("pageerror", (error) => report.pageErrors.push(error.message))
    page.on("console", (message) => {
      if (message.type() === "error") report.consoleErrors.push(message.text())
    })
  })
  await context.route("**/*", (route) => {
    const url = new URL(route.request().url())
    if (url.origin !== origin) {
      report.externalRequests.push(url.href)
      return route.fulfill({ status: 204 })
    }
    if (url.pathname === "/launch/api/admission") return route.fulfill({ json: { status: "queued", queuePosition: 1234 } })
    if (url.pathname.startsWith("/launch/api/")) {
      report.apiRequests.push(url.href)
      return route.fulfill({ status: 204 })
    }
    return route.continue()
  })
}

const screens = [
  {
    name: "waitlist", path: "/launch/?screen=queue", ready: ".lcw-waitlist__content", first: ".lcw-waitlist__position",
    targets: [
      { name: "invite", find: (page) => page.getByRole("button", { name: "Share on X", exact: true }) },
      { name: "instant-access", find: (page) => page.locator(".lcw-waitlist__instant") },
    ],
  },
  {
    name: "landing", path: "/launch/?screen=landing", ready: ".lcw-landing__content", first: ".lcw-landing__text",
    targets: [
      { name: "reserve", find: (page) => page.getByRole("button", { name: "Reserve your tag" }) },
      { name: "terms", find: (page) => page.getByRole("link", { name: "TERMS AND CONDITIONS" }) },
      { name: "privacy", find: (page) => page.getByRole("link", { name: "PRIVACY POLICY" }) },
    ],
  },
]

// `overflows` names the screens the issue reproduced; `fits` the design sizes that never scroll.
const cases = [
  { width: 1280, height: 832, fits: ["waitlist", "landing"] },
  { width: 390, height: 844, touch: true, fits: ["waitlist", "landing"] },
  { width: 375, height: 667, touch: true, overflows: ["waitlist"] },
  { width: 320, height: 480, touch: true, overflows: ["waitlist"] },
  { width: 568, height: 320, touch: true, overflows: ["landing"] },
  { width: 844, height: 390, touch: true },
  { width: 1280, height: 600 },
]

const pageState = (page) => page.evaluate(() => ({
  scrollY: window.scrollY,
  scrollHeight: document.documentElement.scrollHeight,
  scrollWidth: document.documentElement.scrollWidth,
  innerHeight: window.innerHeight,
  innerWidth: window.innerWidth,
}))

// A first arrival opens the notifications sheet over the waitlist; the audit dismissed it too.
async function dismissNotifications(page) {
  const later = page.getByRole("button", { name: /do this later/ })
  const shown = await later.waitFor({ state: "visible", timeout: 2_000 }).then(() => true, () => false)
  if (!shown) return false
  await later.click()
  await page.locator(".lcw-overlay").waitFor({ state: "detached" })
  return true
}

// Only user gestures drive the scroll: a touch swipe (the headless shell ignores synthesized scroll
// gestures, so the touch points are dispatched one by one) or a wheel over the page.
async function gesture(page, touch) {
  const { innerWidth, innerHeight } = await pageState(page)
  const x = Math.round(innerWidth / 2)
  if (touch) {
    const cdp = await page.context().newCDPSession(page)
    const point = (y) => [{ x, y }]
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: point(Math.round(innerHeight * 0.85)) })
    for (let y = Math.round(innerHeight * 0.85) - 10; y >= 20; y -= 10) {
      await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: point(y) })
    }
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] })
    await cdp.detach()
  } else {
    await page.mouse.move(x, innerHeight / 2)
    await page.mouse.wheel(0, innerHeight)
  }
  await page.waitForTimeout(300)
}

async function scrollToEndByGesture(page, touch) {
  let gestures = 0
  for (; gestures < 12; gestures += 1) {
    const { scrollY, innerHeight, scrollHeight } = await pageState(page)
    if (scrollY + innerHeight >= scrollHeight - 1) break
    await gesture(page, touch)
  }
  return { ...(await pageState(page)), gestures }
}

// Viewport-relative geometry of a target, and whether its center is hit by itself, not a cover.
const targetState = (locator) => locator.evaluate((el) => {
  const r = el.getBoundingClientRect()
  const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)
  return {
    name: el.getAttribute("aria-label") ?? el.textContent.trim(),
    x: r.x, y: r.y, width: r.width, height: r.height,
    withinViewport: r.y >= -0.5 && r.y + r.height <= window.innerHeight + 0.5 && r.x >= -0.5 && r.x + r.width <= window.innerWidth + 0.5,
    hit: hit !== null && (hit === el || el.contains(hit)),
    cover: hit && !(hit === el || el.contains(hit)) ? `${hit.tagName.toLowerCase()}.${hit.className}` : null,
  }
})

for (const { width, height, touch = false, overflows = [], fits = [] } of cases) {
  test(`campaign screens keep every action reachable at ${width}x${height}${touch ? " (touch)" : ""}`, { timeout: 180_000 }, async () => {
    const name = `${width}x${height}`
    const report = {
      viewport: { width, height, touch }, screens: {}, ok: false,
      externalRequests: [], apiRequests: [], pageErrors: [], consoleErrors: [],
    }
    const failures = []
    try {
      for (const screen of screens) {
        const context = await browser.newContext({
          viewport: { width, height }, deviceScaleFactor: 1, reducedMotion: "reduce", colorScheme: "dark",
          hasTouch: touch, isMobile: touch, serviceWorkers: "block", locale: "en-US", timezoneId: "UTC",
        })
        try {
          await isolate(context, report)
          const page = await context.newPage()
          page.setDefaultTimeout(20_000)
          await page.goto(`${origin}${screen.path}`, { waitUntil: "domcontentloaded" })
          await page.locator(screen.ready).waitFor({ state: "visible" })
          const dismissed = await dismissNotifications(page)
          await page.evaluate(async () => {
            await document.fonts.ready
            await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
          })
          const label = `${screen.name} ${name}`
          const result = { dismissedNotifications: dismissed, targets: {} }
          report.screens[screen.name] = result
          result.top = await pageState(page)
          result.header = await page.locator(".lcw-header").evaluate((el) => el.getBoundingClientRect().toJSON())
          result.first = await page.locator(screen.first).evaluate((el) => el.getBoundingClientRect().toJSON())
          await page.screenshot({ path: path.join(output, `${name}-${screen.name}-top.png`), animations: "disabled" })
          const overflowing = result.top.scrollHeight > result.top.innerHeight + 1
          result.afterGesture = await scrollToEndByGesture(page, touch)
          for (const target of screen.targets) {
            const locator = target.find(page)
            await locator.scrollIntoViewIfNeeded()
            await page.waitForTimeout(100)
            result.targets[target.name] = { ...(await targetState(locator)), scrollY: (await pageState(page)).scrollY }
          }
          await page.screenshot({ path: path.join(output, `${name}-${screen.name}-end.png`), animations: "disabled" })
          try {
            assert.ok(result.top.scrollWidth <= width, `${label} adds no horizontal page scroll`)
            assert.ok(result.first.top >= result.header.bottom - 0.5, `${label} content starts below the header (${result.first.top} < ${result.header.bottom})`)
            if (overflows.includes(screen.name)) assert.equal(overflowing, true, `${label} content exceeds the viewport`)
            if (fits.includes(screen.name)) assert.equal(overflowing, false, `${label} fits without scrolling`)
            const reached = result.afterGesture
            assert.ok(reached.scrollY + reached.innerHeight >= reached.scrollHeight - 1, `${label} ${touch ? "touch swipes" : "wheel"} reach the end of the document (${reached.scrollY} of ${reached.scrollHeight - reached.innerHeight})`)
            for (const target of screen.targets) {
              const state = result.targets[target.name]
              assert.equal(state.withinViewport, true, `${label} "${state.name}" is within the viewport after scrolling`)
              assert.equal(state.hit, true, `${label} "${state.name}" is covered by ${state.cover}`)
              if (fits.includes(screen.name)) assert.equal(state.scrollY, 0, `${label} "${state.name}" needs no scrolling`)
              // Trial click: in view, stable, and receiving pointer events.
              await target.find(page).click({ trial: true })
            }
          } catch (error) {
            failures.push(error.message)
          }
        } finally {
          await context.close()
        }
      }
      if (failures.length > 0) assert.fail(failures.join("\n"))
      assert.deepEqual(report.pageErrors, [])
      report.ok = true
    } catch (error) {
      report.error = { message: error.message, stack: error.stack }
      throw error
    } finally {
      await writeFile(path.join(output, `${name}.json`), JSON.stringify(report, null, 2) + "\n")
    }
  })
}
