import { expect, test } from "@playwright/test"
import { chapters, expectCinematic, headingOpacity, scrollTo, scrollY, walk, watchErrors } from "./helpers"

test.describe("journey", () => {
  test("full forward scroll reveals every chapter, ends at the invitation", async ({ page }) => {
    const errors = watchErrors(page)
    await page.goto("/")
    await expectCinematic(page)
    const boxes = await chapters(page)
    expect(boxes.length).toBe(11)
    await walk(page, boxes, "forward")
    await scrollTo(page, await page.evaluate(() => document.body.scrollHeight))
    await page.waitForTimeout(200)
    await expect(page.getByTestId("cta-primary")).toBeVisible()
    await expect(page.getByTestId("availability")).toContainText("private beta")
    expect(errors).toEqual([])
  })

  test("full backward scroll restores every previous scene", async ({ page }) => {
    const errors = watchErrors(page)
    await page.goto("/")
    const boxes = await chapters(page)
    await scrollTo(page, await page.evaluate(() => document.body.scrollHeight))
    await page.waitForTimeout(250)
    await walk(page, boxes, "backward")
    await scrollTo(page, 0)
    await page.waitForTimeout(250)
    expect(await headingOpacity(page, "money-is-personal")).toBeGreaterThan(0.6)
    expect(errors).toEqual([])
  })

  test("reversing direction at every chapter boundary stays stable", async ({ page }) => {
    const errors = watchErrors(page)
    await page.goto("/")
    const boxes = await chapters(page)
    for (let i = 1; i < boxes.length; i++) {
      const edge = boxes[i].top
      // Oscillate across the boundary several times.
      for (const delta of [-40, 40, -12, 12, -40, 40]) {
        await scrollTo(page, edge + delta)
        await page.waitForTimeout(60)
      }
      // Land just after the boundary: the new chapter should render.
      await scrollTo(page, edge + 10)
      await page.waitForTimeout(150)
    }
    expect(errors).toEqual([])
  })

  test("fast full-page jumps (trackpad-style) resolve cleanly", async ({ page }) => {
    const errors = watchErrors(page)
    await page.goto("/")
    const bottom = await page.evaluate(() => document.body.scrollHeight)
    for (let round = 0; round < 3; round++) {
      await scrollTo(page, bottom)
      await page.waitForTimeout(90)
      await scrollTo(page, 0)
      await page.waitForTimeout(90)
    }
    await page.waitForTimeout(300)
    expect(await headingOpacity(page, "money-is-personal")).toBeGreaterThan(0.6)
    expect(errors).toEqual([])
  })

  test("inertial-style stepped scrolling stays stable", async ({ page, isMobile }) => {
    const errors = watchErrors(page)
    await page.goto("/")
    if (isMobile) {
      // Decaying flick bursts, like touch inertia.
      await page.evaluate(async () => {
        for (let flick = 0; flick < 6; flick++) {
          let v = 260
          while (v > 8) {
            window.scrollBy(0, v)
            v *= 0.82
            await new Promise((r) => setTimeout(r, 16))
          }
          await new Promise((r) => setTimeout(r, 120))
        }
      })
    } else {
      for (let i = 0; i < 40; i++) {
        await page.mouse.wheel(0, 700)
        await page.waitForTimeout(25)
      }
    }
    await page.waitForTimeout(400)
    const y = await scrollY(page)
    expect(y).toBeGreaterThan(1000)
    expect(errors).toEqual([])
  })

  test("refresh mid-journey restores the same scene", async ({ page }) => {
    await page.goto("/")
    const boxes = await chapters(page)
    const proof = boxes.find((b) => b.id === "proof-without-display")!
    await scrollTo(page, proof.top + 400)
    await page.waitForTimeout(700)
    await page.reload()
    await page.waitForTimeout(700)
    // Either the browser restored scroll or the hash deep link did; both land in proof.
    const y = await scrollY(page)
    expect(Math.abs(y - (proof.top + 400)) < 60 || Math.abs(y - proof.top) < 60).toBe(true)
  })
})
