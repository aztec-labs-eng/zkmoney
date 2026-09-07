import assert from "node:assert/strict"
import test from "node:test"
import path from "node:path"
import { readFile } from "node:fs/promises"
import { runStep } from "../plan.mjs"
import { startCaptureServer, walletDir } from "../server.mjs"
import { loadChromium, localBaseUrl, installCaptureGuard, verificationErrors } from "../capture-support.mjs"

test("shared dialog traps focus, keeps nested Escape local, and restores focus and scroll ownership", { timeout: 120_000 }, async () => {
  const { server, origin } = await startCaptureServer(Number(process.env.UI_CAPTURE_TEST_PORT ?? 5784))
  const browser = await loadChromium(path.resolve(walletDir, "../.."), process.env.PLAYWRIGHT_BROWSERS_PATH).launch({ headless: true })
  try {
    for (const viewport of [{ width: 390, height: 667 }, { width: 1280, height: 832 }]) {
      const context = await browser.newContext({ viewport, serviceWorkers: "block" })
      const report = {}
      await context.grantPermissions(["local-network-access"], { origin })
      await installCaptureGuard(context, localBaseUrl(origin), report)
      const page = await context.newPage()
      await page.goto(`${origin}/?demo=fresh`)
      await page.locator(".ww-shell").waitFor()
      await page.evaluate(async () => (await import("/scripts/ui-capture/fixtures/dialog-probe.tsx")).mountDialogProbe())
      const opener = page.getByRole("button", { name: "Open probe", exact: true })
      await opener.click()
      const outer = page.getByRole("dialog", { name: "Outer probe", exact: true })
      assert.equal(await outer.evaluate((node) => node.matches(":modal")), true)
      assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).overflow), "hidden")
      await page.keyboard.press("Shift+Tab")
      assert.equal(await page.getByRole("button", { name: "Hold probe" }).evaluate((node) => node === document.activeElement), true)
      await page.keyboard.press("Tab")
      assert.equal(await outer.getByRole("button", { name: "Close", exact: true }).evaluate((node) => node === document.activeElement), true)
      await page.locator("button").filter({ hasText: "Background probe" }).evaluate((node) => node.focus())
      assert.equal(await outer.evaluate((node) => node.contains(document.activeElement)), true)
      await page.getByRole("button", { name: "Open nested probe" }).click()
      const inner = page.getByRole("dialog", { name: "Inner probe", exact: true })
      assert.equal(await inner.evaluate((node) => node.matches(":modal") && node.contains(document.activeElement)), true)
      await page.keyboard.press("Escape")
      await inner.waitFor({ state: "detached" })
      assert.equal(await outer.evaluate((node) => node.matches(":modal")), true)
      assert.equal(await page.getByRole("button", { name: "Open nested probe" }).evaluate((node) => node === document.activeElement), true)
      await page.getByRole("button", { name: "Hold probe" }).click()
      await page.keyboard.press("Escape")
      assert.equal(await outer.evaluate((node) => node.matches(":modal")), true)
      await page.getByRole("button", { name: "Finish probe" }).click()
      await page.keyboard.press("Escape")
      await outer.waitFor({ state: "detached" })
      assert.equal(await opener.evaluate((node) => node === document.activeElement), true)
      assert.notEqual(await page.evaluate(() => getComputedStyle(document.documentElement).overflow), "hidden")
      if (viewport.width === 390) {
        await page.goto(`${origin}/?demo=activity`)
        await page.locator(".ww-shell").waitFor()
        const bell = page.getByRole("button", { name: "Notifications", exact: true })
        await bell.click()
        const notifications = page.getByRole("dialog", { name: "Notifications", exact: true })
        assert.equal(await notifications.evaluate((node) => node.matches(":modal") && node.contains(document.activeElement)), true)
        const bounds = await page.locator(".ww-modal.ww-notifications").boundingBox()
        assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= viewport.width + 1)
        assert.ok(bounds.y >= 0 && bounds.y + bounds.height <= viewport.height + 1)
        assert.ok(bounds.width >= viewport.width - 1, "phone Notifications fills the sheet width")
        await page.evaluate(async () => (await import("/src/errors/errorModal.ts")).showErrorModal({ title: "Nested error probe", message: "Keep the pending notifications open." }))
        const error = page.getByRole("alertdialog", { name: "Nested error probe" })
        await error.getByText("Keep the pending notifications open.").click()
        assert.equal(await notifications.count(), 1, "interacting with a top error must preserve Notifications")
        await page.keyboard.press("Escape")
        await error.waitFor({ state: "detached" })
        assert.equal(await notifications.evaluate((node) => node.matches(":modal") && node.contains(document.activeElement)), true)
        assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).overflow), "hidden")
        await page.setViewportSize({ width: 641, height: 667 })
        await page.waitForFunction(() => document.querySelector('.ww-notifications[role="dialog"]')?.tagName === "DIV")
        assert.equal(await page.locator("dialog:modal").count(), 0)
        assert.notEqual(await page.evaluate(() => getComputedStyle(document.documentElement).overflow), "hidden")
        for (const width of [640, 639]) {
          await page.setViewportSize({ width, height: 667 })
          await page.waitForFunction(() => !!document.querySelector('dialog.ww-modal-overlay:modal'))
          assert.equal(await notifications.evaluate((node) => node.contains(document.activeElement)), true)
        }
        await page.setViewportSize(viewport)
        await page.keyboard.press("Escape")
        await notifications.waitFor({ state: "detached" })
        assert.equal(await bell.evaluate((node) => node === document.activeElement), true)
        for (const destination of ["Share @tag", "Logout"]) for (const method of (destination === "Logout" ? ["Escape", "Close", "Cancel"] : ["Escape", "Close"])) {
          const menuOpener = await page.getByRole("button", { name: "Open menu", exact: true }).elementHandle()
          await menuOpener.click()
          const menu = page.getByRole("dialog", { name: "Wallet menu", exact: true })
          await menu.getByRole("button", { name: destination, exact: true }).click()
          const sheet = page.getByRole("dialog", { name: destination, exact: true })
          await sheet.waitFor()
          assert.equal(await menu.count(), 0)
          assert.equal(await sheet.evaluate((node) => node.matches(":modal") && node.contains(document.activeElement)), true)
          if (destination === "Share @tag") assert.equal(await sheet.locator(":scope > .ww-share-tag-modal").count(), 1)
          assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).overflow), "hidden")
          if (method === "Escape") await page.keyboard.press("Escape")
          else await sheet.getByRole("button", { name: method, exact: true }).click()
          await sheet.waitFor({ state: "detached" })
          console.log("MENU_FOCUS_TRACE", JSON.stringify({ destination, method, originalOpenerConnected: await menuOpener.evaluate((node) => node.isConnected), ...await page.evaluate(() => ({
            activeTag: document.activeElement?.tagName,
            activeLabel: document.activeElement?.getAttribute("aria-label"),
            activeClass: document.activeElement?.className,
            openerConnected: document.querySelector('[aria-label="Open menu"]')?.isConnected,
            focusedOpener: document.activeElement === document.querySelector('[aria-label="Open menu"]'),
          })) }))
          assert.equal(await menuOpener.evaluate((node) => node.isConnected && node === document.activeElement), true, "menu destination restores the original connected opener")
          assert.notEqual(await page.evaluate(() => getComputedStyle(document.documentElement).overflow), "hidden")
        }
      }
      if (viewport.width === 390) {
        await page.getByRole("button", { name: "Open menu", exact: true }).click()
        const nativeMenu = page.locator("#wallet-menu")
        await nativeMenu.evaluate((node) => node.close())
        await page.waitForTimeout(100)
        await nativeMenu.waitFor({ state: "detached" })
        await page.getByRole("button", { name: "Open menu", exact: true }).click()
        await page.getByRole("dialog", { name: "Wallet menu" }).waitFor()
        await page.keyboard.press("Escape")
        await nativeMenu.waitFor({ state: "detached" })
        assert.equal(await page.getByRole("button", { name: "Open menu", exact: true }).getAttribute("aria-expanded"), "false")
        assert.notEqual(await page.evaluate(() => getComputedStyle(document.documentElement).overflow), "hidden")
        await page.goto(`${origin}/?demo=activity`)
        await page.locator(".ww-shell").waitFor()
        for (const width of [639, 640]) {
          await page.setViewportSize({ width, height: 667 })
          await page.getByRole("button", { name: "Open menu", exact: true }).click()
          await page.getByRole("dialog", { name: "Wallet menu" }).waitFor()
          await page.setViewportSize({ width: 641, height: 667 })
          await page.waitForFunction(() => {
            const current = document.querySelector('.ww-sidebar [aria-current="page"]')
            return current && current === document.activeElement && current.getClientRects().length && !current.closest('[inert]')
          })
          assert.equal(await page.locator("#wallet-menu").count(), 0)
          assert.notEqual(await page.evaluate(() => getComputedStyle(document.documentElement).overflow), "hidden")
        }
        await page.setViewportSize(viewport)
        await page.getByRole("button", { name: "Open menu", exact: true }).click()
        await page.keyboard.press("Escape")
        await page.locator("#wallet-menu").waitFor({ state: "detached" })
        await page.getByRole("button", { name: "Open menu", exact: true }).click()
        await page.getByRole("dialog", { name: "Wallet menu" }).getByRole("button", { name: "Contacts", exact: true }).click()
        await page.waitForURL("**/contacts")
        assert.equal(await page.locator("#wallet-menu").count(), 0)
        await page.goto(`${origin}/contacts/ada?demo=activity`)
        await page.locator(".ww-chat__body .ww-bubble").last().waitFor()
        await page.waitForTimeout(100)
        const footer = await page.locator(".ww-chat__foot").boundingBox()
        assert.ok(footer.y >= 0 && footer.y + footer.height <= viewport.height, "conversation opens with footer actions visible")
        await page.evaluate(async () => (await import("/scripts/ui-capture/fixtures/dialog-probe.tsx")).seedAddressOnlyConversation())
        await page.locator(".ww-chat__foot").waitFor({ state: "hidden" })
        await page.waitForTimeout(100)
        const latest = await page.locator(".ww-chat__body .ww-bubble").last().boundingBox()
        console.log("FOOTERLESS_CONVERSATION", JSON.stringify({ latest, ...await page.evaluate(() => ({ scrollY, height: innerHeight, footer: document.querySelector(".ww-chat__foot")?.getClientRects().length, child: document.querySelector(".ww-chat__body")?.lastElementChild?.getBoundingClientRect().toJSON() })) }))
        assert.ok(latest.y >= 0 && latest.y + latest.height <= viewport.height + 1, "a footerless conversation opens at the newest message")
      }
      if (viewport.width === 1280) {
        const shareOpener = await page.getByRole("button", { name: "Share @tag", exact: true }).elementHandle()
        await shareOpener.click()
        const share = page.getByRole("dialog", { name: "Share @tag", exact: true })
        await share.waitFor()
        await share.getByRole("button", { name: "Close", exact: true }).click()
        await share.waitFor({ state: "detached" })
        assert.equal(await shareOpener.evaluate((node) => node === document.activeElement), true)
      }
      await page.evaluate(async () => (await import("/scripts/ui-capture/fixtures/dialog-probe.tsx")).mountDialogProbe())
      await page.getByRole("button", { name: "Open probe", exact: true }).last().click()
      const busy = page.locator('dialog[aria-label="Outer probe"]')
      await busy.getByRole("button", { name: "Hold probe" }).click()
      await busy.evaluate((node) => node.close())
      await page.waitForTimeout(100)
      assert.equal(await busy.evaluate((node) => node.matches(":modal")), true, "a busy sheet reconciles native closure")
      await busy.getByRole("button", { name: "Finish probe" }).click()
      await page.mouse.click(1, 1)
      await busy.waitFor({ state: "detached" })
      await page.getByRole("button", { name: "Open probe", exact: true }).last().click()
      await page.getByRole("button", { name: "Open destination probe", exact: true }).click()
      assert.equal(await page.getByRole("textbox", { name: "Destination probe", exact: true }).evaluate((node) => node === document.activeElement), true)

      await page.goto(`${origin}/contacts/ada/send?demo=activity`)
      const amount = page.getByRole("textbox", { name: "Amount", exact: true })
      await amount.waitFor()
      assert.equal(await amount.evaluate((node) => node === document.activeElement), true, "an explicit Amount autofocus survives native dialog opening")
      await amount.evaluate((node) => node.blur())
      // Programmatic click preserves the non-focusing tap behavior seen on phone buttons.
      await page.getByRole("button", { name: "MAX", exact: true }).evaluate((node) => node.click())
      assert.equal(await amount.evaluate((node) => node === document.activeElement), false, "ordinary form updates must not refocus a deliberately blurred field")
      await amount.fill("24")
      await page.getByRole("button", { name: "Send money", exact: true }).click()
      const send = page.locator('dialog[aria-label="Send"]')
      await page.locator(".ww-pay__summary").waitFor()
      await send.evaluate((node) => node.close())
      await amount.waitFor()
      assert.equal(await send.evaluate((node) => node.matches(":modal")), true, "native close returns confirm to a visible amount step")
      assert.equal(await amount.evaluate((node) => node === document.activeElement), true)
      await page.keyboard.press("Escape")
      await send.waitFor({ state: "detached" })

      assert.deepEqual(verificationErrors(report), [])
      await context.close()
    }
  } finally {
    await browser.close()
    await server.close()
  }
})

test("phone claim toast fits its container and keeps Open and Dismiss reachable", { timeout: 120_000 }, async () => {
  const { server, origin } = await startCaptureServer(Number(process.env.UI_CAPTURE_TEST_PORT ?? 5784))
  const browser = await loadChromium(path.resolve(walletDir, "../.."), process.env.PLAYWRIGHT_BROWSERS_PATH).launch({ headless: true })
  try {
    for (const viewport of [{ width: 390, height: 844 }, { width: 402, height: 879 }, { width: 390, height: 667 }]) {
      const context = await browser.newContext({ viewport, serviceWorkers: "block" })
      const report = {}
      await context.grantPermissions(["local-network-access"], { origin })
      await installCaptureGuard(context, localBaseUrl(origin), report)
      const page = await context.newPage()
      await page.goto(`${origin}/link?demo=activity&flowFixture=success&flowEntry=visitor`)
      await page.getByRole("dialog", { name: "Claim your payment", exact: true }).getByRole("button", { name: "Accept", exact: true }).click()
      const toast = page.locator(".ww-claim-toast")
      const check = async (name) => {
        const control = toast.getByRole("button", { name, exact: true })
        await control.scrollIntoViewIfNeeded()
        await control.click({ trial: true })
        const bounds = await toast.boundingBox()
        const container = await toast.evaluate((node) => node.parentElement.getBoundingClientRect().toJSON())
        assert.ok(bounds.x >= container.x - 1 && bounds.x + bounds.width <= container.x + container.width + 1, "toast stays inside its container")
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), "claim handoff has no horizontal document overflow")
        return control
      }
      const open = await check("Open")
      await open.click()
      const expanded = page.getByRole("dialog", { name: "Claiming payment", exact: true })
      await expanded.getByRole("button", { name: "Cancel", exact: true }).click()
      await expanded.waitFor({ state: "detached" })
      const dismiss = await check("Dismiss")
      await dismiss.click()
      await toast.waitFor({ state: "detached" })
      assert.deepEqual(verificationErrors(report), [])
      await context.close()
    }
  } finally {
    await browser.close()
    await server.close()
  }
})

test("phone paylink details keep the expiry information inside the sheet gutter", { timeout: 120_000 }, async () => {
  const plan = JSON.parse(await readFile(new URL("../plans/flows/paylinks.json", import.meta.url), "utf8"))
  const { server, origin } = await startCaptureServer(Number(process.env.UI_CAPTURE_TEST_PORT ?? 5784))
  const browser = await loadChromium(path.resolve(walletDir, "../.."), process.env.PLAYWRIGHT_BROWSERS_PATH).launch({ headless: true })
  try {
    for (const [index, viewport] of [{ width: 390, height: 844 }, { width: 402, height: 879 }, { width: 390, height: 667 }, { width: 390, height: 667 }].entries()) {
      const context = await browser.newContext({ viewport, serviceWorkers: "block" })
      const report = {}
      await context.grantPermissions(["local-network-access"], { origin })
      await installCaptureGuard(context, localBaseUrl(origin), report)
      const page = await context.newPage()
      await page.clock.setFixedTime(new Date("2026-09-01T12:00:00.000Z"))
      await page.goto(`${origin}/?demo=activity`)
      await page.locator(".ww-shell").waitFor()
      await page.goto(`${origin}${plan.path}`)
      if (index === 3) await page.evaluate(() => {
        for (const [edge, value] of Object.entries({ top: 20, right: 12, bottom: 34, left: 12 })) {
          document.documentElement.style.setProperty(`--ww-safe-area-${edge}`, `${value}px`, "important")
        }
      })
      for (const step of plan.steps) {
        await runStep(page, step, { timeout: 30_000, base: localBaseUrl(origin), shot: async () => {} })
        if (step.file === "created-controls.png") break
      }
      const information = page.locator(".ww-txd__info")
      await information.scrollIntoViewIfNeeded()
      const parent = await information.boundingBox()
      const option = await information.locator(".ww-send-option").boundingBox()
      const text = await information.locator(".ww-send-option__text").boundingBox()
      console.log("PAYLINK_INFO_BOUNDS", JSON.stringify({ viewport, simulatedInsets: index === 3, parent, option, text }))
      assert.ok(option.x >= parent.x - 1 && option.x + option.width <= parent.x + parent.width + 1, "expiry card stays inside the sheet content gutter")
      assert.ok(text.x + text.width <= option.x + option.width - 1, "expiry text keeps padding inside its card")
      assert.ok(await page.locator(".ww-txd").evaluate((node) => node.scrollWidth <= node.clientWidth + 1), "details have no horizontal scrolling")
      assert.deepEqual(verificationErrors(report), [])
      await context.close()
    }
  } finally {
    await browser.close()
    await server.close()
  }
})
