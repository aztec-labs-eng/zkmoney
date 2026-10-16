import assert from "node:assert/strict"
import { after, before, test } from "node:test"
import { mkdir, mkdtemp, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { startCaptureServer, walletDir } from "../server.mjs"
import { installCaptureGuard, loadChromium, localBaseUrl, verificationErrors } from "../capture-support.mjs"
import { settle } from "../plan.mjs"

const repo = path.resolve(walletDir, "../..")
const output = process.env.UI_CAPTURE_MOBILE_PANEL_OUTPUT ?? (await mkdtemp(path.join(tmpdir(), "mobile-panel-")))
const report = []
let server, browser, origin
before(
  async () => {
    await mkdir(output, { recursive: true })
    const started = await startCaptureServer(Number(process.env.UI_CAPTURE_MOBILE_PANEL_PORT ?? 5769))
    server = started.server
    origin = started.origin
    browser = await loadChromium(repo).launch({ headless: true })
    const warmup = await open({ width: 390, height: 844 }, "/activity")
    try {
      const coldImport = (message) =>
        /504 \(Gateway Timeout\)|Failed to fetch dynamically imported module/.test(message)
      assert.deepEqual(warmup.guard.consoleErrors.filter((message) => !coldImport(message)), [])
      assert.deepEqual(warmup.guard.pageErrors.filter((message) => !coldImport(message)), [])
      assert.deepEqual(
        verificationErrors({ ...warmup.guard, consoleErrors: [], pageErrors: [] }),
        [],
      )
      await writeFile(path.join(output, "warmup.json"), JSON.stringify(warmup.guard, null, 2) + "\n")
    } finally {
      await warmup.context.close()
    }
  },
  { timeout: 120_000 },
)
after(async () => {
  await browser?.close()
  await server?.close()
  await writeFile(path.join(output, "report.json"), JSON.stringify(report, null, 2) + "\n")
})

async function open(viewport, route, query = "demo=activity", extra = {}) {
  const { insets, ...contextOptions } = extra
  const context = await browser.newContext({
    viewport,
    hasTouch: true,
    reducedMotion: "reduce",
    serviceWorkers: "block",
    ...contextOptions,
  })
  const guard = {}
  await context.addInitScript(() => {
    window.__mobilePanelErrors = []
    window.addEventListener("error", (event) => window.__mobilePanelErrors.push(event.message))
  })
  if (insets)
    await context.addInitScript((edges) => {
      const apply = () => {
        if (!document.documentElement) return false
        for (const [edge, value] of Object.entries(edges))
          document.documentElement.style.setProperty(`--ww-safe-area-${edge}`, `${value}px`, "important")
        return true
      }
      if (!apply()) {
        const observer = new MutationObserver(() => {
          if (apply()) observer.disconnect()
        })
        observer.observe(document, { childList: true })
      }
    }, insets)
  await context.grantPermissions(["local-network-access"], { origin })
  await installCaptureGuard(context, localBaseUrl(origin), guard)
  await context.route(/^http:\/\/account\.ui-capture\.invalid\/domain\/invite(?:\/status)?\?/, (route) =>
    route.fulfill({
      json: new URL(route.request().url()).pathname.endsWith("/status")
        ? { pending: 0, credited: 0 }
        : { code: "contact-demo" },
    }),
  )
  const page = await context.newPage()
  page.setDefaultTimeout(20_000)
  await page.goto(`${origin}${route}${route.includes("?") ? "&" : "?"}${query}&flowFixture=success`)
  await page.locator(".ww-panel[data-mobile-panel]").waitFor()
  await page.waitForFunction(() => getComputedStyle(document.querySelector("#boot-splash")).display === "none")
  await page.addStyleTag({ content: ".ww-notifications__toast { display: none !important; }" })
  await settle(page)
  await page.evaluate(() => document.fonts.ready)
  const depositInfo = page.getByRole("dialog", { name: "How do private deposits work?", exact: true })
  if (await depositInfo.count()) await depositInfo.getByRole("button", { name: "Got it!", exact: true }).click()
  await page.locator(".ww-panel__scroll").evaluate((node) => {
    node.scrollTop = 0
  })
  await settle(page)
  return { context, page, guard }
}

const read = (page) =>
  page.evaluate(() => {
    const panel = document.querySelector(".ww-panel[data-mobile-panel]")
    const body = panel.querySelector(".ww-panel__scroll")
    const main = panel.closest(".ww-main")
    const rect = (node) => node?.getBoundingClientRect().toJSON()
    const frame = body.getBoundingClientRect()
    const x = (frame.left + frame.right) / 2
    return {
      card: rect(panel),
      row: rect(document.querySelector(".ww-topbar")),
      body: rect(body),
      title: rect(panel.querySelector(".ww-panel__head, .ww-chat__head")),
      tabs: rect(panel.querySelector(".ww-panel__fixed")),
      footer: rect(panel.querySelector(".ww-chat__foot")),
      nav: rect(document.querySelector(".ww-tabbar")),
      runtimeErrors: window.__mobilePanelErrors,
      windowTop: window.scrollY,
      pageMax: document.documentElement.scrollHeight - document.documentElement.clientHeight,
      outerOverflow: getComputedStyle(main).overflowY,
      outerTop: main.scrollTop,
      outerMax: main.scrollHeight - main.clientHeight,
      innerTop: body.scrollTop,
      innerMax: body.scrollHeight - body.clientHeight,
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      cardOverflow: getComputedStyle(panel).overflow,
      bodyOverflow: getComputedStyle(body).overflowY,
      clipsAbove: !body.contains(document.elementFromPoint(x, frame.top - 1)),
      clipsBelow: !body.contains(document.elementFromPoint(x, frame.bottom + 1)),
    }
  })

test("safe areas, short pages, and request controls stay within the frame", { timeout: 120_000 }, async () => {
  const safe = await open({ width: 390, height: 667 }, "/activity", "demo=activity", {
    insets: { top: 20, right: 12, bottom: 34, left: 12 },
  })
  try {
    await safe.page.mouse.move(190, 400)
    await safe.page.mouse.wheel(0, 600)
    await settle(safe.page)
    const state = await read(safe.page)
    checkFixed(state)
    near(state.card.left, 36, "left safe area")
    near(state.card.right, 354, "right safe area")
    near(state.nav.bottom, 667, "bottom safe area")
    assert.deepEqual(verificationErrors(safe.guard), [], JSON.stringify(safe.guard))
    report.push({ name: "safe-areas", state, ok: true })
  } finally {
    await safe.context.close()
  }

  const short = await open({ width: 390, height: 844 }, "/", "demo=empty")
  try {
    await short.page.mouse.move(190, 400)
    await short.page.mouse.wheel(0, 600)
    await settle(short.page)
    const state = await read(short.page)
    checkFixed(state)
    near(state.innerMax, 0, "short body has no extra scroll range")
    assert.deepEqual(verificationErrors(short.guard), [])
    report.push({ name: "short-page", state, ok: true })
  } finally {
    await short.context.close()
  }

  const chat = await open({ width: 390, height: 844 }, "/contacts/ada")
  try {
    await chat.page.locator(".ww-chat__foot").getByRole("button", { name: "Request", exact: true }).click()
    await chat.page.getByRole("textbox", { name: "Request amount", exact: true }).fill("12")
    await chat.page.setViewportSize({ width: 390, height: 500 })
    await settle(chat.page)
    const state = await read(chat.page)
    const form = await chat.page.locator(".ww-chat__foot").boundingBox()
    assert.ok(form.y >= state.card.top)
    assert.ok(form.y + form.height <= state.card.bottom + 1, "request controls fit above the navigation")
    await chat.page.getByRole("textbox", { name: "Request note", exact: true }).fill("Dinner")
    await chat.page.locator(".ww-chat__foot").getByRole("button", { name: "Cancel", exact: true }).click()
    assert.deepEqual(verificationErrors(chat.guard), [])
    report.push({ name: "request-controls", state, ok: true })
  } finally {
    await chat.context.close()
  }
})
const near = (a, b, label) => assert.ok(Math.abs(a - b) <= 1, `${label}: ${a} vs ${b}`)
const checkFixed = (state) => {
  assert.deepEqual(state.runtimeErrors, [], "no errors during layout or scrolling")
  if (state.row) near(state.card.top - state.row.bottom, 24, "card stays 24px below search")
  if (state.title) {
    near(state.title.top, state.card.top, "title stays with the card")
    assert.ok(state.title.bottom <= state.body.top + 1)
  }
  if (state.tabs) assert.ok(state.tabs.bottom <= state.body.top + 1, "tabs stay above the body")
  if (state.footer) assert.ok(state.footer.top >= state.body.bottom - 1, "chat actions stay below the body")
  if (state.nav) assert.ok(state.card.bottom <= state.nav.top - 23, "card clears bottom navigation")
  assert.ok(state.body.bottom <= state.card.bottom - 11, "body clips inside the card")
  assert.equal(state.cardOverflow, "hidden")
  assert.equal(state.bodyOverflow, "auto")
  assert.equal(state.outerOverflow, "clip")
  near(state.outerTop, 0, "main page never scrolls")
  near(state.outerMax, 0, "main page has no scroll range")
  near(state.windowTop, 0, "document never scrolls")
  assert.ok(state.pageMax <= 1, "document has no scroll range")
  assert.equal(state.clipsAbove, true)
  assert.equal(state.clipsBelow, true)
  assert.ok(state.overflow <= 1)
}

test("narrow desktop Activity scrolls only its list from the first wheel event", { timeout: 60_000 }, async () => {
  const { context, page, guard } = await open({ width: 390, height: 844 }, "/activity", "demo=activity", {
    hasTouch: false,
  })
  try {
    const initial = await read(page)
    checkFixed(initial)
    await page.screenshot({ path: path.join(output, "activity-fixed-top.png"), animations: "disabled" })
    await page.mouse.move(initial.body.left + 30, initial.body.top + 60)
    await page.mouse.wheel(0, 10)
    await settle(page)
    const first = await read(page)
    near(first.innerTop, 10, "the first wheel event scrolls the list immediately")
    near(first.card.top, initial.card.top, "the card never moves")
    near(first.tabs.top, initial.tabs.top, "the tabs never move")
    checkFixed(first)

    await page.mouse.wheel(0, 100_000)
    await settle(page)
    const end = await read(page)
    near(end.innerTop, end.innerMax, "the last row is reachable")
    checkFixed(end)
    await page.screenshot({ path: path.join(output, "activity-fixed-bottom.png"), animations: "disabled" })
    await page.mouse.wheel(0, 300)
    await settle(page)
    checkFixed(await read(page))

    await page.mouse.wheel(0, -100_000)
    await settle(page)
    near((await read(page)).innerTop, 0, "reverse scrolling reaches the first row")
    await page.mouse.move(initial.title.left + 20, initial.title.top + 20)
    await page.mouse.wheel(0, 300)
    await page.locator(".ww-main").evaluate((main) => { main.scrollTop = 300 })
    await settle(page)
    const titleGesture = await read(page)
    near(titleGesture.innerTop, 0, "scrolling the fixed title does not move the list")
    checkFixed(titleGesture)
    assert.deepEqual(verificationErrors(guard), [], JSON.stringify(guard))
    report.push({ name: "narrow-desktop-activity", initial, first, end, titleGesture, ok: true })
  } finally {
    await context.close()
  }
})

test("all mobile page cards share bounded scrolling and fixed chrome", { timeout: 300_000 }, async () => {
  const screens = [
    ["activity", "/activity"],
    ["home", "/"],
    ["settings", "/settings"],
    ["payments", "/payments"],
    ["deposit", "/deposit"],
    ["withdraw", "/withdraw"],
    ["contacts", "/contacts", "demo=contacts"],
    ["chat", "/contacts/ada"],
    ["incoming", "/payments/requests"],
    ["outgoing", "/payments/requests/outgoing"],
    ["receive", "/receive"],
    ["savings", "/?account=savings", "demo=savings"],
    ["draft", "/", "demo=onboarding&registrationFixture=draft&nameFixture=available"],
    ["claiming", "/", "demo=empty&registrationFixture=swept&identityFixture=pending"],
  ]
  for (const [name, route, query] of screens) {
    const { context, page, guard } = await open({ width: 390, height: 844 }, route, query)
    try {
      const initial = await read(page)
      checkFixed(initial)
      assert.equal(initial.innerTop, 0)
      await page.mouse.move(initial.body.left + 30, initial.body.top + 60)
      await page.mouse.wheel(0, 600)
      await settle(page)
      const pinned = await read(page)
      checkFixed(pinned)
      near(pinned.card.top, initial.card.top, `${name} card stays fixed from the first gesture`)
      if (pinned.innerMax > 0) assert.ok(pinned.innerTop > 0, `${name} scrolls its body`)
      if (["activity", "settings", "contacts", "chat", "draft"].includes(name))
        await page.screenshot({ path: path.join(output, `${name}-pinned.png`), animations: "disabled" })
      await page.mouse.wheel(0, 100_000)
      await settle(page)
      const end = await read(page)
      near(end.outerTop, end.outerMax, `${name} reaches the outer end`)
      near(end.innerTop, end.innerMax, `${name} reaches the last content`)
      near(end.card.top, pinned.card.top, `${name} card never drifts at the end`)
      if (name === "activity") {
        const received = page.getByRole("button", { name: "Received", exact: true })
        await received.click()
        await settle(page)
        const filtered = await read(page)
        near(filtered.innerTop, 0, "filter resets only the body")
        near(filtered.card.top, pinned.card.top, "filter preserves the pinned card")
      }
      assert.deepEqual(verificationErrors(guard), [], JSON.stringify(guard))
      report.push({ name, initial, pinned, end, ok: true })
    } catch (error) {
      await page.screenshot({ path: path.join(output, `${name}-failure.png`), animations: "disabled" })
      throw error
    } finally {
      await context.close()
    }
  }
})

test("activity updates preserve an active native scroll", { timeout: 60_000 }, async () => {
  const { context, page, guard } = await open({ width: 393, height: 852 }, "/activity", "demo=activity", {
    reducedMotion: "no-preference",
  })
  try {
    const initial = await read(page)
    for (const top of [800, 0]) {
      await page.evaluate((top) => {
        const group = document.querySelector(".ww-activity__group")
        const row = group.lastElementChild.cloneNode(true)
        let updates = 0
        const timer = setInterval(() => {
          group.append(row.cloneNode(true))
          if (++updates === 5) clearInterval(timer)
        }, 60)
        document.querySelector(".ww-panel__scroll").scrollTo({ top, behavior: "smooth" })
      }, top)
      await page.waitForFunction(
        (top) => Math.abs(document.querySelector(".ww-panel__scroll").scrollTop - top) <= 1,
        top,
      )
      await settle(page)
      const state = await read(page)
      if (top > 0) {
        checkFixed(state)
        assert.ok(state.innerTop > 700, "native scrolling continues through activity updates")
        await page.screenshot({ path: path.join(output, "activity-updates-scrolled.png"), animations: "disabled" })
      } else {
        near(state.card.top, initial.card.top, "reverse scrolling keeps the card fixed")
        near(state.innerTop, 0, "reverse scrolling reaches the top of the list")
      }
      report.push({ name: `activity-updates-scroll-${top}`, state, ok: true })
    }
    assert.deepEqual(verificationErrors(guard), [], JSON.stringify(guard))
  } finally {
    await context.close()
  }
})

test(
  "native gestures, focus, resize, and breakpoint changes keep only the body scrolling",
  { timeout: 120_000 },
  async () => {
    const { context, page, guard } = await open({ width: 390, height: 844 }, "/activity")
    try {
      const initial = await read(page)
      await page.mouse.move(190, 400)
      await page.mouse.wheel(0, 10)
      await settle(page)
      const first = await read(page)
      near(first.card.top, initial.card.top, "first gesture leaves the card fixed")
      near(first.innerTop, 10, "first gesture immediately scrolls the body")
      checkFixed(first)
      await page.mouse.wheel(0, 300)
      await settle(page)
      const pinned = await read(page)
      checkFixed(pinned)
      await page.mouse.wheel(0, 500)
      await settle(page)
      const deeper = await read(page)
      near(deeper.card.top, pinned.card.top, "card stays pinned during continued scrolling")
      near(deeper.tabs.top, pinned.tabs.top, "tabs stay fixed during continued scrolling")
      assert.ok(deeper.innerTop > pinned.innerTop)
      await page.mouse.wheel(0, -100_000)
      await settle(page)
      near((await read(page)).card.top, initial.card.top, "reverse scroll restores the initial gap")

      const cdp = await context.newCDPSession(page)
      await cdp.send("Input.synthesizeScrollGesture", {
        x: 190,
        y: 650,
        yDistance: -500,
        speed: 800,
        gestureSourceType: "touch",
      })
      await settle(page)
      const touched = await read(page)
      checkFixed(touched)
      assert.ok(touched.innerTop > 100, "a native touch gesture scrolls the body")

      await page.locator(".ww-panel__scroll button").last().focus()
      await settle(page)
      checkFixed(await read(page))
      const focused = await page.evaluate(() => {
        const focus = document.activeElement.getBoundingClientRect()
        const body = document.querySelector(".ww-panel__scroll").getBoundingClientRect()
        return focus.top >= body.top - 1 && focus.bottom <= body.bottom + 1
      })
      assert.equal(focused, true, "keyboard focus reveals content in the clipped body")

      await page.locator(".ww-panel__scroll").evaluate((body) => {
        const incoming = document.createElement("div")
        incoming.style.height = "300px"
        incoming.textContent = "New activity"
        body.firstElementChild.append(incoming)
        body.scrollTop = body.scrollHeight
      })
      await settle(page)
      const appended = await read(page)
      near(appended.innerTop, appended.innerMax, "new content can scroll to the latest item")
      checkFixed(appended)

      for (const viewport of [
        { width: 320, height: 568 },
        { width: 640, height: 667 },
      ]) {
        await page.setViewportSize(viewport)
        await settle(page)
        checkFixed(await read(page))
      }
      await page.setViewportSize({ width: 641, height: 844 })
      await page.waitForFunction(() => !document.querySelector(".ww-panel[data-mobile-panel]"))
      assert.equal(await page.locator(".ww-panel__scroll").evaluate((node) => getComputedStyle(node).overflowY), "auto")
      await page.setViewportSize({ width: 390, height: 844 })
      await page.locator(".ww-panel[data-mobile-panel]").waitFor()
      await settle(page)
      await page.mouse.move(190, 400)
      await page.mouse.wheel(0, 500)
      await settle(page)
      checkFixed(await read(page))
      await page
        .getByRole("navigation", { name: "Quick navigation" })
        .getByRole("button", { name: "Payments", exact: true })
        .click()
      await page.locator(".ww-panel--entry[data-mobile-panel]").waitFor()
      await settle(page)
      near((await read(page)).outerTop, 0, "a new route keeps the main page fixed")
      await page
        .getByRole("navigation", { name: "Quick navigation" })
        .getByRole("button", { name: "Home", exact: true })
        .click()
      await page.getByTestId("wallet-balance").waitFor()
      await settle(page)
      near((await read(page)).innerTop, 0, "new route content starts at the top")
      assert.deepEqual(verificationErrors(guard), [], JSON.stringify(guard))
      report.push({ name: "gestures-and-resize", initial, first, pinned, touched, ok: true })
    } finally {
      await context.close()
    }
  },
)
