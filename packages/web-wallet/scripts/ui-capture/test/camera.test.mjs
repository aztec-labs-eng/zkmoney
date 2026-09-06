import assert from "node:assert/strict"
import { test } from "node:test"
import { loadChromium } from "../capture-support.mjs"
import { cameraFixtureOptions, cameraStep, installCameraFixture } from "../camera.mjs"
import path from "node:path"

const repo = path.resolve(import.meta.dirname, "../../../../..")

test("camera fixture rejects unsupported configuration", () => {
  assert.throws(() => cameraFixtureOptions({ state: "real" }))
  assert.throws(() => cameraFixtureOptions({ state: "live", payload: 7 }))
})

test("controlled camera permission, live stream and cleanup", async () => {
  const chromium = loadChromium(repo, process.env.PLAYWRIGHT_BROWSERS_PATH)
  const browser = await chromium.launch({ headless: true })
  try {
    for (const state of ["denied", "unavailable", "pending", "live"]) {
      const context = await browser.newContext()
      await installCameraFixture(context, { state })
      const page = await context.newPage()
      await page.goto("about:blank")
      if (["denied", "unavailable"].includes(state)) {
        assert.equal(await page.evaluate(async () => {
          try { await navigator.mediaDevices.getUserMedia({ video: true }); return "unexpected" }
          catch (error) { return error.name }
        }), state === "denied" ? "NotAllowedError" : "NotReadableError")
      } else {
        await page.evaluate(() => { window.pendingCapture = navigator.mediaDevices.getUserMedia({ video: true }) })
        if (state === "pending") {
          assert.equal(await page.evaluate(() => window.__walletCaptureCamera.stats().pending), 1)
          await cameraStep(page, { operation: "grant" })
        }
        const active = await page.evaluate(async () => {
          window.stream = await window.pendingCapture
          return window.stream.getVideoTracks()[0].readyState
        })
        assert.equal(active, "live")
        await cameraStep(page, { operation: "payload", value: "@alice" })
        await assert.rejects(cameraStep(page, { operation: "assertStopped" }), /active tracks/)
        await page.evaluate(() => window.stream.getTracks().forEach((track) => track.stop()))
        const stats = await cameraStep(page, { operation: "assertStopped" })
        assert.equal(stats.stoppedTracks, 1)
      }
      await context.close()
    }
  } finally { await browser.close() }
})
