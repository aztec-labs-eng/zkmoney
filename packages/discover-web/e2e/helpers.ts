import { expect, type Page } from "@playwright/test"

export interface ChapterBox {
  id: string
  top: number
  height: number
}

export function watchErrors(page: Page): string[] {
  const errors: string[] = []
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`))
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(`console: ${m.text()}`)
  })
  return errors
}

export async function chapters(page: Page): Promise<ChapterBox[]> {
  return page.$$eval("section.dw-chapter", (els) =>
    els.map((el) => ({ id: el.id, top: (el as HTMLElement).offsetTop, height: (el as HTMLElement).offsetHeight })),
  )
}

export async function scrollTo(page: Page, y: number): Promise<void> {
  await page.evaluate((yy) => window.scrollTo({ top: yy, behavior: "instant" as ScrollBehavior }), y)
}

export async function scrollY(page: Page): Promise<number> {
  return page.evaluate(() => window.scrollY)
}

/** Opacity of a chapter's visual heading (Reveal-driven). */
export async function headingOpacity(page: Page, id: string): Promise<number> {
  return page.$eval(`#${id} h2.dw-heading`, (el) => Number(getComputedStyle(el).opacity))
}

export async function expectCinematic(page: Page): Promise<void> {
  await expect(page.locator("main[data-experience='cinematic']")).toBeAttached()
  await expect(page.locator("[data-testid='stage-canvas']")).toBeAttached()
}

/** Walk the journey in steps of `stepVh` viewport-heights. Returns nothing but
 * asserts headings appear at each chapter midpoint. */
export async function walk(page: Page, boxes: ChapterBox[], direction: "forward" | "backward") {
  const vh = page.viewportSize()!.height
  const ordered = direction === "forward" ? boxes : [...boxes].reverse()
  for (const box of ordered) {
    const mid = box.top + Math.max(0, (box.height - vh) * 0.55)
    await scrollTo(page, mid)
    await page.waitForTimeout(160)
    if (box.id !== "finale") {
      const op = await headingOpacity(page, box.id)
      expect(op, `${box.id} heading visible at midpoint (${direction})`).toBeGreaterThan(0.35)
    }
  }
}
