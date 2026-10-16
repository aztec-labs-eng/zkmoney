import assert from "node:assert/strict"
import { test } from "node:test"
import path from "node:path"
import { startCaptureServer, walletDir } from "../server.mjs"
import { installCaptureGuard, loadChromium, localBaseUrl, verificationErrors } from "../capture-support.mjs"
import { settle } from "../plan.mjs"

const repo = path.resolve(walletDir, "../..")

test("Withdraw navigation never paints a loading splash or an empty cached picker", { timeout: 120_000 }, async () => {
  const { server, origin } = await startCaptureServer(5791)
  const browser = await loadChromium(repo).launch({ headless: true })
  try {
    for (const viewport of [
      { width: 1280, height: 832 },
      { width: 390, height: 844 },
    ]) {
      const context = await browser.newContext({ viewport, reducedMotion: "reduce", serviceWorkers: "block" })
      const guard = {}
      try {
        await context.grantPermissions(["local-network-access"], { origin })
        await installCaptureGuard(context, localBaseUrl(origin), guard)
        const page = await context.newPage()
        await page.goto(`${origin}/?demo=activity&flowFixture=success`)
        await page.getByTestId("wallet-balance").waitFor()
        await settle(page)
        await page.evaluate(() => {
          window.__withdrawFrames = []
          const sample = () => {
            const panel = document.querySelector(".ww-withdraw")
            const loading = document.querySelector(".ww-main")?.textContent.includes("Loading zk.money")
            if (panel || loading)
              window.__withdrawFrames.push({
                methods: panel?.querySelectorAll(".ww-entry-option").length ?? 0,
                loading: !!loading,
              })
          }
          new MutationObserver(sample).observe(document.querySelector(".ww-content"), {
            childList: true,
            subtree: true,
          })
        })
        const nav = page.locator(viewport.width <= 640 ? ".ww-tabbar" : ".ww-sidebar")
        for (let visit = 0; visit < 3; visit++) {
          await nav.getByRole("button", { name: "Withdraw", exact: true }).click()
          await page.getByRole("heading", { name: "Select withdrawal method" }).waitFor()
          await settle(page)
          assert.equal(await page.locator(".ww-withdraw .ww-entry-option").count(), 3)
          await nav.getByRole("button", { name: "Home", exact: true }).click()
          await page.getByTestId("wallet-balance").waitFor()
        }
        const frames = await page.evaluate(() => window.__withdrawFrames)
        assert.ok(frames.length > 0)
        assert.ok(
          frames.every((frame) => !frame.loading && frame.methods === 3),
          JSON.stringify(frames),
        )
        assert.deepEqual(verificationErrors(guard), [], JSON.stringify(guard))
      } finally {
        await context.close()
      }
    }
  } finally {
    await browser.close()
    await server.close()
  }
})
