import { errors, expect, test } from "@playwright/test"
import type { Page } from "@playwright/test"
import { raceErrorModal } from "../support/browser"

// raceErrorModal on a plain page, so a wait it leaves running fails here in seconds instead of as
// a journey stuck behind a locator handler: Playwright runs a handler only while a call is pending.

/** Longer than Playwright's slowest poll (500 ms), so a call still pending reaches its next check. */
const IDLE_MS = 1_500

async function promptHandlerRuns(page: Page) {
  const runs = { count: 0 }
  await page.addLocatorHandler(page.getByRole("heading", { name: "prompt" }), async () => {
    runs.count++
    await page.evaluate(() => document.getElementById("prompt")!.remove())
  })
  return runs
}

/** Shows the prompt and counts the handler runs a call left pending sets off. */
async function strayRuns(page: Page, runs: { count: number }) {
  await page.evaluate(() => {
    document.body.insertAdjacentHTML("beforeend", `<div id="prompt"><h2>prompt</h2></div>`)
  })
  await new Promise((resolve) => setTimeout(resolve, IDLE_MS))
  return runs.count
}

test("returns on the success text and leaves no call running", async ({ page }) => {
  await page.setContent(`<p id="done" hidden>done</p>`)
  const runs = await promptHandlerRuns(page)
  const outcome = raceErrorModal(page, "done", 5_000)
  await page.evaluate(() => (document.getElementById("done")!.hidden = false))
  await outcome
  expect(await strayRuns(page, runs)).toBe(0)
})

test("reports the error dialog past a hidden match and leaves no call running", async ({
  page,
}) => {
  await page.setContent(`<p hidden>done</p><div id="error"></div>`)
  const runs = await promptHandlerRuns(page)
  const outcome = raceErrorModal(page, "done", 5_000)
  await page.evaluate(() => {
    document.getElementById("error")!.outerHTML = `<div role="alertdialog">boom</div>`
  })
  await expect(outcome).rejects.toThrow("boom")
  expect(await strayRuns(page, runs)).toBe(0)
})

test("fails when the success text matches twice", async ({ page }) => {
  await page.setContent(`<p>done</p><p hidden>done</p>`)
  const failure = await raceErrorModal(page, "done", 5_000).catch((error: unknown) => error)
  // The duplicate check, not the wait running out.
  expect(failure).toBeInstanceOf(Error)
  expect(failure).not.toBeInstanceOf(errors.TimeoutError)
})
