import { expect, test } from "@playwright/test"
import { watchErrors } from "./helpers"

test.describe("accessibility, rendering fallbacks, launch modes", () => {
  test("prefers-reduced-motion still delivers the full journey (scroll-driven only)", async ({ browser }) => {
    const ctx = await browser.newContext({ reducedMotion: "reduce" })
    const page = await ctx.newPage()
    const errors = watchErrors(page)
    await page.goto("http://localhost:4175/")
    await expect(page.locator("main[data-experience='cinematic']")).toBeAttached()
    await expect(page.locator("[data-testid='stage-canvas']")).toBeAttached()
    // The story is fully present.
    for (const id of ["money-is-personal", "proof-without-display", "cannot-hold-your-money"]) {
      await expect(page.locator(`#${id} .dw-sr-only h2`)).toBeAttached()
    }
    await expect(page.getByTestId("cta-primary")).toBeAttached()
    expect(errors).toEqual([])
    await ctx.close()
  })

  test("WebGL failure falls back to the 2D-rendered journey, not a blank page", async ({ browser }) => {
    const ctx = await browser.newContext()
    const page = await ctx.newPage()
    const errors = watchErrors(page)
    // three.js logs an expected console error when the context is unavailable.
    const unexpected = () => errors.filter((e) => !/webgl/i.test(e))
    await page.addInitScript(() => {
      const orig = HTMLCanvasElement.prototype.getContext
      // Kill WebGL only; 2D stays alive.
      HTMLCanvasElement.prototype.getContext = function (
        this: HTMLCanvasElement,
        type: string,
        ...args: unknown[]
      ) {
        if (type.includes("webgl")) return null
        return (orig as (t: string, ...a: unknown[]) => unknown).call(this, type, ...args)
      } as typeof HTMLCanvasElement.prototype.getContext
    })
    await page.goto("http://localhost:4175/")
    await page.waitForTimeout(600)
    await expect(page.locator("[data-testid='stage-canvas']")).toBeAttached()
    await expect(page.locator("[data-testid='stage-webgl']")).toHaveCount(0)
    const op = await page.$eval("#money-is-personal h2.dw-heading", (el) => Number(getComputedStyle(el).opacity))
    expect(op).toBeGreaterThan(0.6)
    expect(unexpected()).toEqual([])
    await ctx.close()
  })

  test("keyboard: skip link is first focus and jumps to content", async ({ page, isMobile }) => {
    test.skip(isMobile === true, "keyboard focus flow is a desktop concern")
    await page.goto("/")
    await page.keyboard.press("Tab")
    await expect(page.locator(".dw-skip-link")).toBeFocused()
    await page.keyboard.press("Enter")
    await page.waitForTimeout(300)
    expect(page.url()).toContain("#main")
  })

  test("keyboard: page keys scroll the journey", async ({ page, isMobile }) => {
    test.skip(isMobile === true, "no hardware keys on touch")
    await page.goto("/")
    await page.locator("body").click({ position: { x: 400, y: 400 } })
    await page.keyboard.press("PageDown")
    await page.keyboard.press("PageDown")
    await page.waitForTimeout(600)
    expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(500)
  })

  test("sr-only narrative exists for every chapter", async ({ page }) => {
    await page.goto("/")
    const srBlocks = page.locator("section.dw-chapter .dw-sr-only")
    await expect(srBlocks).toHaveCount(10)
    await expect(page.locator("#proof-without-display .dw-sr-only")).toContainText("zero-knowledge")
  })

  test("launch modes change the call to action", async ({ page }) => {
    await page.goto("/?mode=live#finale")
    await expect(page.getByTestId("availability")).toContainText("live")
    await page.goto("/?mode=invite#finale")
    await expect(page.getByTestId("availability")).toContainText("waves")
    await page.goto("/#finale")
    await expect(page.getByTestId("availability")).toContainText("private beta")
  })

  test("external CTA opens in a new tab with rel protections", async ({ page }) => {
    await page.goto("/#finale")
    const cta = page.getByTestId("cta-primary")
    await expect(cta).toHaveAttribute("target", "_blank")
    await expect(cta).toHaveAttribute("rel", /noreferrer/)
  })

  test("no third-party requests: everything loads from the site origin", async ({ page }) => {
    const external: string[] = []
    page.on("request", (req) => {
      const url = new URL(req.url())
      if (url.host !== "localhost:4175") external.push(req.url())
    })
    await page.goto("/")
    await page.waitForTimeout(800)
    expect(external).toEqual([])
  })
})
