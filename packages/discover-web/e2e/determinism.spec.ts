import { expect, test } from "@playwright/test"
import { chapters, scrollTo } from "./helpers"

/** Proof of bidirectional determinism: with the ambient clock frozen, a scroll
 * position must render pixel-identical frames whether reached from above or below. */
test.describe("bidirectional determinism", () => {
  test("frames at chapter midpoints are identical from either direction", async ({ page }) => {
    await page.goto("/?freeze=1")
    // Wait for the WebGL layer to take over from the 2D full-frame fallback so
    // both samples render through the same pipeline.
    await page.waitForSelector(".dw-stage[data-mode='overlay']", { timeout: 20_000 })
    await page.waitForTimeout(500)
    const boxes = await chapters(page)
    const vh = page.viewportSize()!.height
    const bottom = await page.evaluate(() => document.body.scrollHeight)
    // Sample three demanding scenes: exposure graph, tags handoff, trust tableau.
    for (const id of ["a-payment-tells-a-story", "send-to-a-person", "cannot-hold-your-money"]) {
      const box = boxes.find((b) => b.id === id)!
      const target = box.top + (box.height - vh) * 0.5
      // Arrive from above. (Settles > 250ms so the nav rail's CSS transition,
      // whose start state depends on the approach direction, has finished.)
      await scrollTo(page, 0)
      await page.waitForTimeout(120)
      await scrollTo(page, target)
      await page.waitForTimeout(500)
      const fromAbove = await page.screenshot()
      // Arrive from below.
      await scrollTo(page, bottom)
      await page.waitForTimeout(120)
      await scrollTo(page, target)
      await page.waitForTimeout(500)
      const fromBelow = await page.screenshot()
      expect(fromAbove.equals(fromBelow), `${id}: identical frame from both directions`).toBe(true)
    }
  })
})
