/**
 * The pay page over an attached PDF: the amount, the account and the source rise to proved once the
 * stream and page lanes close in the browser.
 */

import { readFileSync } from "node:fs"
import { expect, test, type Page } from "@playwright/test"

import { attachedMessage } from "../e2e/message.ts"
import { clearProvingQueue, configureProver, loadExtension, stubGmailSession } from "./harness"

const THREADS = Number(process.env.PROVE_THREADS ?? 16)
const ID = "demo-attached"

const RECORDS = (
  JSON.parse(readFileSync(new URL("../fixtures/corpus/keys.json", import.meta.url), "utf8")) as {
    records: Record<string, string>
  }
).records

/** Each row's label, value and mark. */
const marks = (page: Page): Promise<Record<string, { value: string; mark: string | null }>> =>
  page.$eval("#rows", (list) => {
    const cells = Array.from(list.children)
    const out: Record<string, { value: string; mark: string | null }> = {}
    for (let i = 0; i + 1 < cells.length; i += 2) {
      const dd = cells[i + 1]!
      out[cells[i]!.textContent ?? ""] = {
        value: dd.textContent ?? "",
        mark: dd.querySelector<HTMLElement>(".mark")?.dataset.mark ?? null,
      }
    }
    return out
  })

async function settle(page: Page, selector: string, done: RegExp, timeoutMs: number) {
  const deadline = Date.now() + timeoutMs
  let last = ""
  while (Date.now() < deadline) {
    const text = (await page.locator(selector).textContent()) ?? ""
    if (text !== last) {
      console.log(`  [${new Date().toISOString().slice(11, 19)}] ${selector} ${text}`)
      last = text
    }
    if (done.test(text)) return
    if (/stopped|unavailable|cannot|Could not/i.test(text)) throw new Error(`${selector}: ${text}`)
    await page.waitForTimeout(2_000)
  }
  throw new Error(`${selector} did not settle in ${timeoutMs}ms, last: ${last}`)
}

test("the pay page proves the PDF's amount and account", async () => {
  const message = attachedMessage()
  const ext = await loadExtension()
  try {
    await stubGmailSession(ext, [{ id: ID, raw: message.raw }], RECORDS)
    await clearProvingQueue(ext)
    console.log(`  proving: ${await configureProver(ext)}`)
    await ext.worker.evaluate(
      (url) =>
        chrome.offscreen.createDocument({
          url,
          reasons: ["WORKERS" as chrome.offscreen.Reason],
          justification: "pay page pdf proof test",
        }),
      `prove.html?queue=1&threads=${THREADS}`,
    )
    const page = await ext.context.newPage()
    page.on("pageerror", (e) => console.log(`  [page error] ${e.message}`))
    await page.goto(
      `chrome-extension://${ext.extensionId}/pay.html?threads=${THREADS}#${encodeURIComponent(ID)}`,
    )
    await expect(page.locator("#rows")).toBeVisible()
    const before = await marks(page)
    console.log(`  before: ${JSON.stringify(before)}`)
    expect(before["Source"]?.value).toBe("the attached PDF")
    expect(before["Amount"]?.mark).toBe("read")

    await page.locator("#pay-service").click()
    const started = Date.now()
    await settle(
      page,
      "#prove-status",
      /entirely in this browser|by the proving service/,
      30 * 60_000,
    )
    console.log(`  proved in ${((Date.now() - started) / 1000).toFixed(1)}s`)
    // The job records, so a run that reattached or retried says so.
    const jobs = await ext.worker.evaluate(async () => {
      const held = await chrome.storage.local.get(null)
      return Object.entries(held)
        .filter(([key]) => key.startsWith("prove.job."))
        .map(([, job]) => job)
    })
    console.log(`  jobs: ${JSON.stringify(jobs)}`)

    const after = await marks(page)
    console.log(`  after: ${JSON.stringify(after)}`)
    const details = await page.locator("#prove-rows").textContent()
    console.log(`  details: ${details}`)
    expect(details).toContain("PDF pages")
    expect(after["Amount"]?.mark).toBe("proved")
    expect(after["Pays to"]?.mark).toBe("proved")
    expect(after["Source"]?.mark).toBe("proved")
  } finally {
    await ext.close()
  }
})
