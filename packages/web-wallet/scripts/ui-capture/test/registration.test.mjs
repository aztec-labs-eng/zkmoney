import assert from "node:assert/strict"
import { test } from "node:test"
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises"
import { createHash } from "node:crypto"
import { execFileSync } from "node:child_process"
import { tmpdir } from "node:os"
import path from "node:path"
import { startCaptureServer, walletDir } from "../server.mjs"
import { installCaptureGuard, loadChromium, localBaseUrl, verificationErrors } from "../capture-support.mjs"
import { FIXTURE_TIME, settle } from "../plan.mjs"

const repo = path.resolve(walletDir, "../..")
const phones = [{ width: 390, height: 844 }, { width: 402, height: 879 }, { width: 390, height: 667 }]
const safeInsets = { top: 47, right: 6, bottom: 34, left: 6 }
const states = [
  { name: "free", query: "flowFixture=success&registrationFixture=free", dismissible: true },
  { name: "pending", query: "flowFixture=success&registrationFixture=awaiting", dismissible: false },
  { name: "terms", query: "mock=create&handle=demo", dismissible: false },
  { name: "dismissible-preview", query: "mock=deposit-free&handle=demo", dismissible: true },
]
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex")

async function geometry(card) {
  return card.evaluate((node) => {
    const sheet = node.closest(".ww-modal")
    const rail = node.parentElement.querySelector(".ww-scroll-rail")
    const button = sheet.querySelector('.ww-modal__close button')
    const cardBox = node.getBoundingClientRect()
    const closeBox = button?.getBoundingClientRect()
    const overlap = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top
    const collisions = []
    let visibleTextLines = 0
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT)
    while (walker.nextNode()) {
      const text = walker.currentNode
      if (!text.textContent.trim()) continue
      const range = document.createRange()
      range.selectNodeContents(text)
      for (const rect of range.getClientRects()) {
        const visible = { left: Math.max(rect.left, cardBox.left), right: Math.min(rect.right, cardBox.right), top: Math.max(rect.top, cardBox.top), bottom: Math.min(rect.bottom, cardBox.bottom) }
        if (visible.right <= visible.left || visible.bottom <= visible.top) continue
        visibleTextLines++
        if (closeBox && overlap(visible, closeBox)) collisions.push({ text: text.textContent.trim(), line: rect.toJSON(), visible })
      }
    }
    return {
      sheet: sheet.getBoundingClientRect().toJSON(), card: cardBox.toJSON(), rail: rail?.getBoundingClientRect().toJSON() ?? null, close: closeBox?.toJSON() ?? null,
      scrollTop: node.scrollTop, scrollHeight: node.scrollHeight, clientHeight: node.clientHeight,
      scrollWidth: document.documentElement.scrollWidth, visibleTextLines, collisions,
    }
  })
}

test("registration keeps phone Close outside scrolling text and preserves paid and terms gates", { timeout: 300_000 }, async () => {
  const output = await mkdtemp(path.join(tmpdir(), "ult786-registration-layout-"))
  const report = {
    scope: "Actual registration surfaces with existing local demo fixtures. Bounds and dismissal checks only; no passkey, registration, transaction, device or design approval.",
    source: execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim(),
    sourceStatus: execFileSync("git", ["status", "--porcelain"], { cwd: repo, encoding: "utf8" }).trim(),
    sourceHashes: {}, cases: [], failures: [],
  }
  for (const file of ["src/ui/shell.css", "src/features/onboarding/RegistrationSheet.tsx", "src/features/onboarding/OnboardingCard.tsx", "scripts/ui-capture/test/registration.test.mjs"]) {
    report.sourceHashes[file] = hash(await readFile(path.join(walletDir, file)))
  }
  const environments = [
    ...phones.flatMap((viewport) => [{ viewport, colorScheme: "dark", insets: null }, { viewport, colorScheme: "light", insets: safeInsets }]),
    ...["dark", "light"].map((colorScheme) => ({ viewport: { width: 1280, height: 832 }, colorScheme, insets: null })),
  ]
  const { server, origin } = await startCaptureServer(Number(process.env.UI_CAPTURE_TEST_PORT ?? 5786))
  let browser
  try {
    browser = await loadChromium(repo, process.env.PLAYWRIGHT_BROWSERS_PATH).launch({ headless: true })
    for (const environment of environments) for (const state of states) {
      const { viewport, colorScheme, insets } = environment
      const name = `${viewport.width}x${viewport.height}-${colorScheme}${insets ? "-insets" : ""}-${state.name}`
      const entry = { name, ...environment, state: state.name, fixtureQuery: state.query, samples: [], screenshots: [] }
      const context = await browser.newContext({ viewport, colorScheme, reducedMotion: "reduce", locale: "en-US", timezoneId: "UTC", serviceWorkers: "block" })
      const guard = {}
      try {
        await context.grantPermissions(["local-network-access"], { origin })
        await installCaptureGuard(context, localBaseUrl(origin), guard)
        if (insets) await context.addInitScript((edges) => {
          document.addEventListener("DOMContentLoaded", () => {
            for (const [edge, value] of Object.entries(edges)) document.documentElement.style.setProperty(`--ww-safe-area-${edge}`, `${value}px`, "important")
          })
        }, insets)
        const page = await context.newPage()
        page.setDefaultTimeout(20_000)
        await page.clock.setFixedTime(new Date(FIXTURE_TIME))
        if (insets) await (await context.newCDPSession(page)).send("Emulation.setSafeAreaInsetsOverride", { insets })
        await page.goto(`${origin}/claim?demo=onboarding&${state.query}`)
        const card = page.locator(".ww-reg-sheet__card")
        const scroller = page.locator(".ww-reg-sheet .ww-modal__body")
        await card.waitFor()
        await settle(page)
        await page.evaluate(() => document.fonts.ready)
        const close = page.locator('.ww-reg-sheet > .ww-modal__close').getByRole("button", { name: "Close", exact: true })
        assert.equal(await close.count(), Number(state.dismissible), "existing gate determines whether Close is rendered")
        const maximum = await scroller.evaluate((node) => node.scrollHeight - node.clientHeight)
        // Sample intermediate positions as well as the retained top, middle and bottom stills.
        const positions = [...new Set([0, ...Array.from({ length: Math.ceil(maximum / 24) }, (_, i) => Math.min(maximum, i * 24)), maximum / 2, maximum])].sort((a, b) => a - b)
        for (const top of positions) {
          await scroller.evaluate((node, value) => { node.scrollTop = value }, top)
          await page.evaluate(() => new Promise(requestAnimationFrame))
          entry.samples.push(await geometry(scroller))
        }
        for (const [label, top] of [["top", 0], ["middle", maximum / 2], ["bottom", maximum]]) {
          await scroller.evaluate((node, value) => { node.scrollTop = value }, top)
          await page.evaluate(() => new Promise(requestAnimationFrame))
          const file = `${name}-${label}.png`
          const bytes = await page.screenshot({ path: path.join(output, file), animations: "disabled" })
          entry.screenshots.push({ file, sha256: hash(bytes), geometry: await geometry(scroller) })
        }
        for (const sample of entry.samples) {
          assert(sample.visibleTextLines > 0, "the scrolled registration content remains visible")
          assert(sample.scrollWidth <= viewport.width, "no horizontal document overflow")
          assert(sample.sheet.top >= -1 && sample.sheet.bottom <= viewport.height + 1, "sheet stays within viewport")
          assert(sample.card.top >= sample.sheet.top + 24, "scrolling stays below the rounded top edge")
          assert(sample.card.bottom <= sample.sheet.bottom - 24, "scrolling stays above the rounded bottom edge")
          if (sample.rail) {
            assert(sample.rail.top >= sample.card.top - 1, "rail starts inside the scroll region")
            assert(sample.rail.bottom <= sample.card.bottom + 1, "rail ends inside the scroll region")
          }
          if (sample.close && viewport.width <= 640) {
            assert.deepEqual(sample.collisions, [], "visible registration text must never intersect Close while scrolling")
            assert(sample.card.top >= sample.close.bottom, "phone Close has reserved space outside the scroll viewport")
            assert(sample.close.left >= 0 && sample.close.right <= viewport.width && sample.close.top >= 0 && sample.close.bottom <= viewport.height, "Close is fully visible")
          }
        }
        if (state.dismissible) {
          await close.click({ trial: true })
          await close.focus()
          const dialog = page.getByRole("dialog", { name: "Account setup", exact: true })
          await page.keyboard.press("Tab")
          assert(await dialog.evaluate((node) => node.contains(document.activeElement)), "Tab stays in the registration dialog")
          // Onboarding stays open on Escape; only its Close control dismisses it.
          await page.keyboard.press("Escape")
          await settle(page)
          assert(await card.isVisible(), "Escape leaves the registration sheet open")
          assert(await page.locator("dialog:modal").count() > 0, "Escape leaves the native frame open")
          entry.dismissal = "Close (Escape stays open)"
          await close.click()
          await card.waitFor({ state: "detached" })
          assert.equal(await page.locator("dialog:modal").count(), 0, "dismissal closes the native frame")
          assert.notEqual(await page.evaluate(() => getComputedStyle(document.documentElement).overflow), "hidden", "dismissal releases document scrolling")
        } else {
          await page.keyboard.press("Escape")
          assert.equal(await card.count(), 1, "paid or terms gate remains open without Close")
        }
        entry.passed = true
      } catch (error) {
        entry.passed = false
        entry.error = String(error)
        report.failures.push({ name, error: String(error) })
      } finally {
        entry.guardErrors = verificationErrors(guard)
        if (entry.guardErrors.length) { entry.passed = false; report.failures.push({ name, guardErrors: entry.guardErrors }) }
        report.cases.push(entry)
        await context.close()
      }
    }
  } finally {
    await browser?.close()
    await server.close()
    report.ok = report.failures.length === 0
    await writeFile(path.join(output, "report.json"), JSON.stringify(report, null, 2) + "\n")
    console.log("REGISTRATION_LAYOUT_REPORT", path.join(output, "report.json"))
  }
  assert.deepEqual(report.failures, [])
})

test("Home signup previews keep tag selection and funding inside the wallet shell", { timeout: 180_000 }, async () => {
  const { server, origin } = await startCaptureServer(Number(process.env.UI_CAPTURE_HOME_PORT ?? 5787))
  const output = process.env.UI_CAPTURE_HOME_OUTPUT ?? await mkdtemp(path.join(tmpdir(), "signup-home-layout-"))
  await mkdir(output, { recursive: true })
  const reports = []
  const browser = await loadChromium(repo, process.env.PLAYWRIGHT_BROWSERS_PATH).launch({ headless: true })
  try {
    for (const viewport of [{ width: 1280, height: 832 }, { width: 900, height: 700 }, { width: 390, height: 844 }, { width: 320, height: 667 }]) {
      for (const state of ["draft", "funding"]) {
        const context = await browser.newContext({ viewport, serviceWorkers: "block", reducedMotion: "reduce" })
        const guard = {}
        try {
          await context.grantPermissions(["local-network-access"], { origin })
          await installCaptureGuard(context, localBaseUrl(origin), guard)
          await context.route(/^http:\/\/account\.ui-capture\.invalid\/domain\/invite(?:\/status)?\?/, (route) =>
            route.fulfill({ json: new URL(route.request().url()).pathname.endsWith("/status")
              ? { pending: 0, credited: 0 } : { code: "signup-demo" } }),
          )
          const page = await context.newPage()
          const query = state === "draft"
            ? "demo=onboarding&flowFixture=success&registrationFixture=draft&nameFixture=available"
            : "demo=empty&flowFixture=success&registrationFixture=free&identityFixture=pending"
          await page.goto(`${origin}/?${query}`)
          await page.getByTestId(state === "draft" ? "activation-draft" : "activation-home").waitFor()
          await page.waitForFunction(() => getComputedStyle(document.querySelector("#boot-splash")).display === "none")
          await settle(page)
          assert.equal(new URL(page.url()).pathname, "/", "signup stays on Home")
          assert.equal(await page.locator(".ww-invite").count(), 0, "campaign chrome is absent")
          await page.evaluate(() => document.fonts.ready)
          const home = page.getByTestId(state === "draft" ? "activation-draft" : "activation-home")
          const layout = await home.evaluate((el) => {
            const rect = node => node.getBoundingClientRect().toJSON()
            const heading = el.querySelector("h2")
            return {
              steps: [...el.querySelectorAll(".ww-activation__row")].map(row => ({ id: row.dataset.step, state: row.dataset.stepState, ...rect(row) })),
              cards: [...el.querySelectorAll(".ww-activation__choice")].map(rect),
              heading: { width: heading.clientWidth, content: heading.scrollWidth, whiteSpace: getComputedStyle(heading).whiteSpace },
              gradient: getComputedStyle(heading.querySelector(".zkm-gradient-text")).backgroundImage,
              pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
            }
          })
          reports.push({ viewport, state, layout })
          assert.deepEqual(layout.steps.map(row => row.id), ["tag", "passkey", "deposit"])
          assert.deepEqual(layout.steps.map(row => row.state), state === "draft" ? ["current", "pending", "pending"] : ["done", "done", "current"])
          assert.ok(layout.steps[0].bottom < layout.steps[1].top && layout.steps[1].bottom < layout.steps[2].top, "steps are stacked horizontal rows")
          assert.equal(layout.cards.length, state === "draft" ? 3 : 0)
          if (state === "draft") assert.ok(layout.cards.every(card => card.top === layout.cards[0].top), "tag choices stay in one row")
          assert.equal(await home.locator(".ww-activation__choice-mark").count(), state === "draft" ? 3 : 0, "expanded choices have selection circles")
          assert.equal(await home.locator('.ww-activation__choice[data-selected="true"]').count(), 0, "no tag is selected by default")
          for (const row of await home.locator('[data-step-state="pending"]').all()) {
            assert.equal(await row.locator(".ww-activation__status").innerText(), "Pending")
            assert.equal(await row.getByRole("button").count(), 0, "pending rows have no action button")
          }
          assert.equal(layout.heading.whiteSpace, "nowrap")
          assert.ok(layout.heading.content <= layout.heading.width + 1, "greeting fits one line")
          assert.ok(layout.gradient.includes("linear-gradient"), "tag uses the brand gradient")
          assert.ok(layout.pageOverflow <= 1, "no horizontal page overflow")
          assert.equal(await home.locator(".ww-activation__choice-cta").count(), 0, "tag choices have no footer actions")
          assert.equal(await home.getByTestId("activation-reroll-tag").count(), 0)
          if (state === "draft") {
            assert.ok((await home.getByTestId("activation-choose-own").innerText()).includes("Pick the custom tag you want for $5."))
            const tints = await home.evaluate(el => [
              getComputedStyle(el.querySelector(".ww-activation__tag-heading")).color,
              getComputedStyle(el.querySelector(".ww-activation__tag-heading .ww-activation__eyebrow")).color,
              getComputedStyle(el.querySelector('[data-step="passkey"] .ww-activation__action')).color,
            ])
            assert.equal(new Set(tints).size, 1, "Step 1 uses the pending-card text tint")
          }
          await page.screenshot({ path: path.join(output, `${viewport.width}-${state}.png`) })
          if (state === "draft") {
            assert.equal(await page.getByTestId("activation-keep-tag").getAttribute("aria-pressed"), "false")
            assert.deepEqual(await home.locator(".ww-activation__choice").evaluateAll(cards => cards.map(el => getComputedStyle(el).backgroundColor)), ["rgb(24, 24, 24)", "rgb(24, 24, 24)", "rgb(24, 24, 24)"], "tag cards stay charcoal")
            assert.equal(await home.locator("button[data-testid=activation-create-passkey]").count(), 0)
            await page.getByTestId("activation-keep-tag").click()
            assert.equal(await home.locator('[aria-current="step"]').getAttribute("data-step"), "passkey")
            assert.equal(await home.locator(".ww-activation__choice").count(), 0)
            assert.equal(await home.locator('[data-step="tag"] .ww-activation__status').innerText(), "Completed")
            assert.equal(await home.locator('[data-step="passkey"] .zkm-primary-btn').count(), 1)
            await page.screenshot({ path: path.join(output, `${viewport.width}-passkey.png`) })
            await page.getByTestId("activation-edit-tag").click()
            await page.getByTestId("past-user-verify").click()
            const verification = page.getByRole("dialog", { name: "Verify your old wallet", exact: true })
            await verification.waitFor()
            await verification.getByRole("button", { name: "Close", exact: true }).click()
            assert.equal(await home.locator('[aria-current="step"]').getAttribute("data-step"), "tag")
            await page.getByTestId("activation-choose-own").click()
            const picker = page.getByRole("dialog", { name: "Choose your zk.money @tag", exact: true })
            const customTag = viewport.width === 320 ? "w".repeat(32) : "local-demo"
            await picker.getByRole("textbox", { name: "Your tag", exact: true }).fill(customTag)
            await picker.getByRole("button", { name: "Continue", exact: true }).click()
            await picker.waitFor({ state: "detached" })
            const greeting = home.getByRole("heading", { name: `Hi, you’re @${customTag}`, exact: true })
            await greeting.waitFor()
            assert.ok(await greeting.evaluate(el => el.scrollWidth <= el.clientWidth + 1), "custom tag keeps the greeting on one line")
            assert.ok(await greeting.evaluate(el => parseFloat(getComputedStyle(el).fontSize) >= 20), "long tags keep a readable font size")
            assert.equal(await home.locator('[aria-current="step"]').getAttribute("data-step"), "passkey")
            assert.equal(await home.locator(".ww-activation__choice").count(), 0)
            assert.ok((await home.locator('[data-step="tag"]').innerText()).includes(`@${customTag}`))
            assert.ok(await home.evaluate(el => el.scrollWidth <= el.clientWidth + 1), "collapsed tag does not overflow")
          } else {
            assert.equal(await home.locator(".ww-activation__status").count(), 2)
            assert.equal(await home.locator('[data-step="deposit"] .zkm-primary-btn').count(), 1)
            await page.getByTestId("activation-deposit").click()
            await page.getByRole("dialog", { name: "Deposit to activate your account", exact: true }).waitFor()
          }
          await page.screenshot({ path: path.join(output, `${viewport.width}-${state}-opened.png`) })
          assert.deepEqual(verificationErrors(guard), [], JSON.stringify(guard.consoleErrors))
        } finally {
          await context.close()
        }
      }
    }
  } finally {
    await browser.close()
    await server.close()
    await writeFile(path.join(output, "report.json"), JSON.stringify(reports, null, 2) + "\n")
    console.log("SIGNUP_HOME_LAYOUT_REPORT", output)
  }
})
