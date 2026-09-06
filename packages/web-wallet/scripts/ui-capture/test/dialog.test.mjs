import assert from "node:assert/strict"
import test from "node:test"
import path from "node:path"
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
      assert.deepEqual(verificationErrors(report), [])
      await context.close()
    }
  } finally {
    await browser.close()
    await server.close()
  }
})
