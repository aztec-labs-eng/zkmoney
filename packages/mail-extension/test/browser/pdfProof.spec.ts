/**
 * The pay page over an attached PDF: the amount and the account rise to proved once the stream and
 * page lanes close in the browser.
 */

import { readFileSync } from "node:fs"
import { expect, test, type Page } from "@playwright/test"

import { attachedBytesMessage } from "../e2e/message.ts"
import { pdfInvoicePages } from "../e2e/pdf.ts"
import { INVOICE_LINES } from "../e2e/invoice.ts"
import {
  clearProvingQueue,
  configureProver,
  loadExtension,
  stubGmailSession,
  MemorySampler,
} from "./harness"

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
        value: dd.querySelector(".value")?.textContent ?? "",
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
  const message = attachedBytesMessage(
    pdfInvoicePages(
      [
        [...INVOICE_LINES, "Queries: billing@acme.com"],
        [
          "Payment terms: pay the balance shown on page one",
          "Queries: billing@acme.com",
          ...Array.from(
            { length: 18 },
            () => "Please retain this invoice with your records for future correspondence.",
          ),
        ],
      ],
      3600,
    ),
  )
  const ext = await loadExtension()
  const memory = new MemorySampler(process.pid)
  memory.start()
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
    await expect(page.locator("#step-extracted .step-line")).toHaveText("From the attached PDF")
    expect(before["Amount"]?.mark).toBe("read")

    const started = Date.now()
    // Exercise the production offscreen queue without creating a payment at a configured service.
    await page.evaluate((id) => chrome.runtime.sendMessage({ type: "PROVE_START", id }), ID)
    await settle(page, "#prove-status", /^Invoice proved/, 30 * 60_000)
    console.log(`  proved in ${((Date.now() - started) / 1000).toFixed(1)}s`)
    // The job records, so a run that reattached or retried says so.
    const jobs = await ext.worker.evaluate(async () => {
      const held = await chrome.storage.local.get(null)
      return Object.entries(held)
        .filter(([key]) => key.startsWith("prove.job."))
        .map(([, job]) => job)
    })
    console.log(`  jobs: ${JSON.stringify(jobs)}`)
    const shape = await ext.worker.evaluate(async (id) => {
      const key = `prove.result.${id}`
      const result = (await chrome.storage.local.get(key))[key] as
        | {
            format?: string
            boundBody?: { leafCount: number; nodeCount: number }
            attachment?: {
              streams?: { proofs?: unknown[] }
              pages?: { proof?: { roots?: { isNode: boolean }[] } }
            }
          }
        | undefined
      return {
        format: result?.format,
        bodyLeaves: result?.boundBody?.leafCount,
        bodyNodes: result?.boundBody?.nodeCount,
        streams: result?.attachment?.streams?.proofs?.length,
        pages: result?.attachment?.pages?.proof?.roots?.length,
        pageNodes: result?.attachment?.pages?.proof?.roots?.filter((root) => root.isNode).length,
      }
    }, ID)
    expect(shape.format).toBe("pdf-bound-v2")
    expect(shape.bodyLeaves).toBeGreaterThan(1)
    expect(shape.bodyNodes).toBe((shape.bodyLeaves ?? 0) - 1)
    expect(shape.streams).toBe(2)
    expect(shape.pages).toBe(2)
    expect(shape.pageNodes).toBeGreaterThan(0)

    const after = await marks(page)
    console.log(`  after: ${JSON.stringify(after)}`)
    expect(after["Amount"]?.mark).toBe("proved")
    expect(after["Pays to"]?.mark).toBe("proved")
  } finally {
    memory.stop()
    console.log(
      `  PDF v2 memory: ${memory.peakTotalMiB.toFixed(
        0,
      )} MiB browser/driver total; ${memory.peakProcessMiB.toFixed(0)} MiB largest process`,
    )
    await ext.close()
  }
})
