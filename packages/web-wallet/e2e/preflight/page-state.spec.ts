import { expect, test } from "@playwright/test"
import { pageState } from "../support/pageState"

// pageState on plain pages: what a failed test prints for each page stays bounded, keeps a modal that renders last,
// and never throws.

const LABEL = "context 0 page 0"
const DIALOG = "last dialog"
const row = (i: number) => `row ${i}`

test("a long page keeps its head and its last dialog within the bound", async ({ page }) => {
  await page.setContent(
    `<main>${Array.from({ length: 500 }, (_, i) => `<p>${row(i)}</p>`).join("")}</main>` +
      `<div role="dialog" aria-label="${DIALOG}"><button>Close</button></div>`,
  )
  const state = await pageState(page, LABEL)
  expect(state.split("\n").length).toBeLessThan(130)
  expect(state).toContain(row(0))
  expect(state).toContain(DIALOG)
  expect(state).not.toContain(row(250))
})

test("a closed page reports itself closed", async ({ page }) => {
  const open = await pageState(page, LABEL)
  await page.close()
  const closed = await pageState(page, LABEL)
  expect(closed).not.toBe(open)
  expect(closed.startsWith(`[page state] ${LABEL} ${page.url()}`)).toBe(true)
})
