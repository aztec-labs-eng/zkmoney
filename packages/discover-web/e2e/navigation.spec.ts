import { expect, test } from "@playwright/test"
import { chapters, expectCinematic, scrollTo, scrollY, watchErrors } from "./helpers"

test.describe("navigation and deep links", () => {
  test("deep link lands on the requested chapter", async ({ page }) => {
    const errors = watchErrors(page)
    await page.goto("/#proof-without-display")
    await page.waitForTimeout(900)
    const boxes = await chapters(page)
    const proof = boxes.find((b) => b.id === "proof-without-display")!
    expect(Math.abs((await scrollY(page)) - proof.top)).toBeLessThan(60)
    expect(errors).toEqual([])
  })

  test("deep link to features section works", async ({ page }) => {
    await page.goto("/")
    await page.locator(".dw-header-cta", { hasText: "Skip to features" }).click()
    await page.waitForTimeout(1200)
    await expect(page.locator("#features h2")).toBeInViewport()
  })

  test("chapter rail navigates and updates history; back returns", async ({ page, isMobile }) => {
    test.skip(isMobile === true, "rail is hidden on small viewports")
    await page.goto("/")
    await page.waitForTimeout(400)
    await page.locator(".dw-nav a").nth(3).click()
    await page.waitForTimeout(2400)
    expect(page.url()).toContain("#proof-without-display")
    const boxes = await chapters(page)
    const proof = boxes.find((b) => b.id === "proof-without-display")!
    expect(Math.abs((await scrollY(page)) - proof.top)).toBeLessThan(80)
    await page.goBack()
    await page.waitForTimeout(900)
    expect(await scrollY(page)).toBeLessThan(proof.top)
  })

  test("scrolling reflects the current chapter in the URL (replace, not push)", async ({ page }) => {
    await page.goto("/")
    const boxes = await chapters(page)
    const tags = boxes.find((b) => b.id === "send-to-a-person")!
    await scrollTo(page, tags.top + 300)
    await page.waitForTimeout(500)
    expect(page.url()).toContain("#send-to-a-person")
  })

  test("feature cards link back into the journey", async ({ page }) => {
    await page.goto("/#finale")
    await page.waitForTimeout(700)
    await page.locator("[data-feature='deposits']").click()
    await page.waitForTimeout(2400)
    const boxes = await chapters(page)
    const bridge = boxes.find((b) => b.id === "from-ethereum")!
    const y = await scrollY(page)
    expect(Math.abs(y - bridge.top)).toBeLessThan(120)
  })

  test("404 page exists and offers a way home", async ({ page }) => {
    await page.goto("/404.html")
    await expect(page.locator("h1")).toContainText("private")
    await expect(page.locator("a[href='/']")).toBeVisible()
  })

  test("metadata: canonical, description, og tags", async ({ page }) => {
    await page.goto("/")
    await expectCinematic(page)
    expect(await page.locator("link[rel='canonical']").getAttribute("href")).toBe(
      "https://discover.zk.money/",
    )
    expect(await page.locator("meta[property='og:image']").getAttribute("content")).toContain("og.png")
    expect(await page.locator("meta[name='description']").getAttribute("content")).toContain("Aztec")
    expect(await page.title()).toContain("zk.money")
  })
})
