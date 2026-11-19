import assert from "node:assert/strict"
import { before, after, test } from "node:test"
import path from "node:path"
import { startCaptureServer, walletDir } from "../../scripts/ui-capture/server.mjs"
import { loadChromium, localBaseUrl, installCaptureGuard, verificationErrors } from "../../scripts/ui-capture/capture-support.mjs"
import { FIXTURE_TIME } from "../../scripts/ui-capture/plan.mjs"

// Phone sheet geometry through the real cascade, which jsdom cannot check.
let server, browser, base
const repo = path.resolve(walletDir, "../..")
before(async () => {
  const chromium = loadChromium(repo, process.env.PLAYWRIGHT_BROWSERS_PATH)
  const started = await startCaptureServer(Number(process.env.PHONE_SHEETS_PORT ?? 5494))
  server = started.server
  base = localBaseUrl(started.origin)
  browser = await chromium.launch({ headless: true, args: ["--disable-dev-shm-usage"] })
}, { timeout: 120_000 })
after(async () => {
  try { await browser?.close() } finally { await server?.close() }
})

const near = (actual, expected, label) => assert.ok(Math.abs(actual - expected) < 1, `${label}: ${actual}, expected ${expected}`)
const dialogFor = (page, label) => page.locator(`dialog[aria-label="${label}"]:modal`)
const animationsDone = (dialog) => dialog.locator(":scope > .ww-modal").evaluate((el) =>
  Promise.all(el.getAnimations({ subtree: true }).map((animation) => animation.finished.catch(() => {}))))

// A phone context on the demo fixtures, with the deposit address sheet open.
async function depositSheet(width, height, report) {
  const context = await browser.newContext({
    viewport: { width, height }, deviceScaleFactor: 1, reducedMotion: "reduce", hasTouch: true, isMobile: true,
    colorScheme: "dark", serviceWorkers: "block", locale: "en-US", timezoneId: "UTC",
  })
  await context.grantPermissions(["local-network-access"], { origin: base.origin })
  await installCaptureGuard(context, base, report)
  const page = await context.newPage()
  page.setDefaultTimeout(20_000)
  await page.clock.setFixedTime(new Date(FIXTURE_TIME))
  await page.goto(`${base.origin}/?demo=activity`, { waitUntil: "domcontentloaded" })
  await page.locator(".ww-shell").waitFor({ state: "visible" })
  await page.goto(`${base.origin}/deposit?flowFixture=success`, { waitUntil: "domcontentloaded" })
  await page.locator(".ww-deposit-disclaimer").waitFor({ state: "visible" })
  await page.getByRole("button", { name: "Got it!" }).click()
  await page.getByRole("button", { name: /^USDC/ }).click()
  const dialog = page.locator("dialog.ww-modal-overlay:modal")
  await animationsDone(dialog)
  return { context, page, dialog }
}

const sheetGeometry = (dialog) => dialog.evaluate((el) => {
  const sheet = el.querySelector(":scope > .ww-modal")
  const r = sheet.getBoundingClientRect()
  return { paddingBottom: getComputedStyle(el).paddingBottom, top: r.top, bottom: r.bottom, height: r.height }
})

for (const { width, height } of [{ width: 375, height: 667 }, { width: 390, height: 844 }]) {
  // Half the screen, as an iPhone keyboard with its suggestion bar takes.
  const KEYBOARD = Math.round(height / 2)
  test(`the sheet sits above a ${KEYBOARD}px keyboard at ${width}x${height}, no taller than what stays visible`, { timeout: 120_000 }, async () => {
    const report = {}
    const { context, dialog } = await depositSheet(width, height, report)
    try {
      const visible = height - KEYBOARD
      const closed = await sheetGeometry(dialog)
      near(closed.bottom, height, "sheet bottom with the keyboard closed")
      assert.ok(closed.height > visible, `the sheet is taller than ${visible}px, so the cap below is exercised`)
      // What useKeyboardInset writes on the dialog while the keyboard is up.
      await dialog.evaluate((el, { inset, visible }) => {
        el.style.setProperty("--ww-keyboard-inset", `${inset}px`)
        el.style.setProperty("--ww-visible-height", `${visible}px`)
      }, { inset: KEYBOARD, visible })
      const open = await sheetGeometry(dialog)
      assert.equal(open.paddingBottom, `${KEYBOARD}px`, "the dialog keeps the keyboard's height free")
      near(open.bottom, visible, "sheet bottom with the keyboard open")
      assert.ok(open.height <= visible + 0.5, `sheet height ${open.height} within the visible ${visible}px`)
      assert.ok(open.top >= 0, "the sheet stays on screen")
      assert.deepEqual(verificationErrors(report), [])
    } finally {
      await context.close()
    }
  })
}

test("a page sheet stays within what the keyboard leaves visible", { timeout: 120_000 }, async () => {
  const report = {}
  const { context, dialog } = await depositSheet(390, 844, report)
  try {
    const visible = 844 - 422
    // The page variant's classes on a real sheet: its own size rules, under the same dialog rules.
    await dialog.evaluate((el, { inset, visible }) => {
      el.classList.add("ww-modal-overlay--page")
      el.querySelector(":scope > .ww-modal").classList.add("ww-modal--page")
      el.style.setProperty("--ww-keyboard-inset", `${inset}px`)
      el.style.setProperty("--ww-visible-height", `${visible}px`)
    }, { inset: 422, visible })
    await animationsDone(dialog)
    const g = await dialog.evaluate((el) => {
      const r = el.querySelector(":scope > .ww-modal").getBoundingClientRect()
      return { top: r.top, bottom: r.bottom }
    })
    assert.ok(g.top >= 0, `page sheet top ${g.top} on screen`)
    assert.ok(g.bottom <= visible + 0.5, `page sheet bottom ${g.bottom} above the keyboard at ${visible}`)
  } finally {
    await context.close()
  }
})

test("the phone card keeps the address on one line inside the card at 375px", { timeout: 120_000 }, async () => {
  const report = {}
  const { context, dialog } = await depositSheet(375, 667, report)
  try {
    const g = await dialog.evaluate((el) => {
      const address = el.querySelector('[data-testid="deposit-address"]')
      const row = address.closest(".ww-sheet__fact")
      const card = address.closest(".ww-sheet__facts")
      const r = (e) => e.getBoundingClientRect()
      return {
        address: r(address).toJSON(), row: r(row).toJSON(), card: r(card).toJSON(),
        lineHeight: parseFloat(getComputedStyle(address).lineHeight) || parseFloat(getComputedStyle(address).fontSize) * 1.5,
        scrollWidth: document.documentElement.scrollWidth,
      }
    })
    assert.ok(g.address.height <= g.lineHeight + 1, `address is one line: ${g.address.height}px for a ${g.lineHeight}px line`)
    assert.ok(g.address.right <= g.card.right + 0.5 && g.address.left >= g.card.left - 0.5, "address stays inside the card")
    assert.ok(g.address.left >= g.row.left, "address stays in its row")
    assert.ok(g.scrollWidth <= 375, `no horizontal page scroll: ${g.scrollWidth}`)
    assert.deepEqual(verificationErrors(report), [])
  } finally {
    await context.close()
  }
})

// The Move funds sheet on the savings fixtures, with a picker beside each amount.
async function moveFundsSheet(width, height, report) {
  const context = await browser.newContext({
    viewport: { width, height }, deviceScaleFactor: 1, reducedMotion: "reduce", hasTouch: true, isMobile: true,
    colorScheme: "dark", serviceWorkers: "block", locale: "en-US", timezoneId: "UTC",
  })
  await context.grantPermissions(["local-network-access"], { origin: base.origin })
  await installCaptureGuard(context, base, report)
  const page = await context.newPage()
  page.setDefaultTimeout(20_000)
  await page.clock.setFixedTime(new Date(FIXTURE_TIME))
  await page.goto(`${base.origin}/savings?demo=fresh&flowFixture=success&savingsFixture=switch`, { waitUntil: "domcontentloaded" })
  await page.getByTestId("savings-balance").waitFor({ state: "visible" })
  await page.getByRole("button", { name: "Move funds", exact: true }).first().click()
  await page.getByTestId("move-change-to").waitFor({ state: "visible" })
  const dialog = page.locator("dialog.ww-modal-overlay:modal")
  await animationsDone(dialog)
  return { context, page, dialog }
}

const headerGeometry = (dialog) => dialog.evaluate((el) => {
  const sheet = el.querySelector(":scope > .ww-modal")
  const box = (node) => {
    const r = node.getBoundingClientRect()
    return { top: r.top, bottom: r.bottom, left: r.left, right: r.right }
  }
  const list = sheet.querySelector('[role="listbox"]')
  return {
    sheet: box(sheet),
    paddingBottom: parseFloat(getComputedStyle(sheet).paddingBottom),
    scrollTop: sheet.scrollTop,
    close: box(sheet.querySelector(".ww-deposit-warning__close")),
    title: box(sheet.querySelector(".ww-deposit-sheet__head .zkm-gradient-text")),
    list: list && box(list),
  }
})

for (const { width, height } of [{ width: 375, height: 600 }, { width: 402, height: 879 }]) {
  test(`opening a picker keeps the sheet's header and size in place at ${width}x${height}`, { timeout: 120_000 }, async () => {
    const report = {}
    const { context, page, dialog } = await moveFundsSheet(width, height, report)
    try {
      const closed = await headerGeometry(dialog)
      await page.getByTestId("move-change-to").click()
      await dialog.locator('[role="listbox"]').waitFor({ state: "visible" })
      await animationsDone(dialog)
      const open = await headerGeometry(dialog)
      assert.ok(open.scrollTop > 0, "the list scrolls the sheet's body, so the header is exercised")
      near(open.sheet.top, closed.sheet.top, "sheet top")
      near(open.sheet.bottom, closed.sheet.bottom, "sheet bottom")
      for (const side of ["top", "right"]) near(open.close[side], closed.close[side], `close button ${side}`)
      near(open.title.top, closed.title.top, "title top")
      assert.ok(open.close.top - open.sheet.top >= 24 - 0.5, `close button keeps its top inset: ${open.close.top - open.sheet.top}px`)
      assert.ok(open.list.bottom <= open.sheet.bottom - open.paddingBottom + 0.5,
        `list ends ${open.sheet.bottom - open.list.bottom}px above the sheet's edge, clear of its ${open.paddingBottom}px padding`)
      assert.deepEqual(verificationErrors(report), [])
    } finally {
      await context.close()
    }
  })
}

test("a step with a crumb keeps its corner buttons and crumb 24px in at 390x667", { timeout: 120_000 }, async () => {
  const report = {}
  const context = await browser.newContext({
    viewport: { width: 390, height: 667 }, deviceScaleFactor: 1, reducedMotion: "reduce", hasTouch: true, isMobile: true,
    colorScheme: "dark", serviceWorkers: "block", locale: "en-US", timezoneId: "UTC",
  })
  try {
    await context.grantPermissions(["local-network-access"], { origin: base.origin })
    await installCaptureGuard(context, base, report)
    const page = await context.newPage()
    page.setDefaultTimeout(20_000)
    await page.clock.setFixedTime(new Date(FIXTURE_TIME))
    await page.goto(`${base.origin}/?demo=fresh`, { waitUntil: "domcontentloaded" })
    await page.locator(".ww-shell").waitFor({ state: "visible" })
    await page.goto(`${base.origin}/dev/mock/deposit/method`, { waitUntil: "domcontentloaded" })
    const dialog = page.locator("dialog.ww-modal-overlay:modal")
    await dialog.locator(".ww-deposit-warning__close").waitFor({ state: "visible" })
    await animationsDone(dialog)
    const measure = () => dialog.evaluate((el) => {
      const sheet = el.querySelector(":scope > .ww-modal")
      const top = sheet.getBoundingClientRect().top
      const inset = (selector) => sheet.querySelector(selector).getBoundingClientRect().top - top
      return {
        padding: parseFloat(getComputedStyle(sheet).paddingTop),
        scrollTop: sheet.scrollTop,
        back: inset(".ww-deposit-warning__back"),
        close: inset(".ww-deposit-warning__close"),
        crumb: inset(":scope > [class*=crumbBar]"),
      }
    })
    const still = await measure()
    assert.ok(still.padding > 32, `the crumb deepens the sheet's top padding: ${still.padding}px`)
    for (const name of ["back", "close", "crumb"]) near(still[name], 24, `${name} inset`)
    // What useKeyboardInset writes while a keyboard leaves 260px: the capped sheet scrolls its body.
    await dialog.evaluate((el) => {
      el.style.setProperty("--ww-visible-height", "260px")
      const sheet = el.querySelector(":scope > .ww-modal")
      sheet.scrollTop = sheet.scrollHeight
    })
    const scrolled = await measure()
    assert.ok(scrolled.scrollTop > 0, "the capped sheet scrolls its body")
    for (const name of ["back", "close", "crumb"]) near(scrolled[name], 24, `${name} inset with the body scrolled`)
    assert.deepEqual(verificationErrors(report), [])
  } finally {
    await context.close()
  }
})
