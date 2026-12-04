import { expect, test } from "@playwright/test"
import { CLOSED, pageState } from "../support/pageState"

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
  await page.close()
  const state = await pageState(page, LABEL)
  expect(state.startsWith(`[page state] ${LABEL} ${page.url()}`)).toBe(true)
  expect(state.split(": ").at(-1)).toBe(CLOSED)
})
