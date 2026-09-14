/**
 * The pay page pays a supplier's bank account through the service: one press files the demo
 * invoice, quotes it on the bank route, and shows the deposit Bridge attested for it.
 *
 * Needs the invoice service with Bridge configured (`INVOICE_SCANNER_BRIDGE_*` set; the sandbox
 * host is fine) and answering the corpus DKIM key, and a built extension. The Gmail tab and the
 * DNS lookup are stubbed inside the extension's own worker as in `escrowPay.spec.ts`. Everything
 * between is production code: the page, the service, Bridge.
 *
 * The message prints its remittance block the way a provider files it, because the letterhead
 * form of the demo reads as no address at all, and an account with no address is not filed.
 */

import { readFileSync } from "node:fs"
import { expect, test, type Page } from "@playwright/test"

import { INVOICE, INVOICE_LINES_FILED } from "../e2e/invoice.ts"
import { printedMessage } from "../e2e/message.ts"
import { clearProvingQueue, loadExtension, stubGmailSession } from "./harness"

const SERVICE = new URL(process.env.INVOICE_SCANNER_ORIGIN ?? "http://localhost:8090").origin

const ID = "demo-filed"

const RECORDS = (
  JSON.parse(readFileSync(new URL("../fixtures/corpus/keys.json", import.meta.url), "utf8")) as {
    records: Record<string, string>
  }
).records

/** Waits on a status line, printing each new one and failing the moment it names a refusal. */
async function settle(
  page: Page,
  selector: string,
  done: RegExp,
  timeoutMs: number,
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  let last = ""
  while (Date.now() < deadline) {
    const text = (await page.locator(selector).textContent()) ?? ""
    if (text !== last) {
      console.log(`  [${new Date().toISOString().slice(11, 19)}] ${selector} ${text}`)
      last = text
    }
    if (done.test(text)) return
    if (/refused|Stopped|No invoice service/i.test(text)) throw new Error(`${selector}: ${text}`)
    await page.waitForTimeout(1_000)
  }
  throw new Error(`${selector} did not settle in ${timeoutMs}ms, last: ${last}`)
}

/** A `<dl>` read back as the pairs it renders. */
const rows = (page: Page, id: string): Promise<Record<string, string>> =>
  page.$eval(`#${id}`, (list) => {
    const cells = Array.from(list.children)
    const out: Record<string, string> = {}
    for (let i = 0; i + 1 < cells.length; i += 2) {
      const dd = cells[i + 1]!
      // A long id shows cut; the whole of it is the copy button's title.
      out[cells[i]!.textContent ?? ""] =
        dd.querySelector(".copy")?.getAttribute("title") ?? dd.textContent ?? ""
    }
    return out
  })

test("the pay page pays a bank account through the service", async () => {
  const health = (await (await fetch(`${SERVICE}/health`)).json()) as {
    lanes: Record<string, string>
  }
  console.log(`  payouts lane: ${health.lanes.payouts}`)
  expect(health.lanes.payouts).toMatch(/^bridge /)

  const message = printedMessage(INVOICE_LINES_FILED)
  const ext = await loadExtension()
  try {
    await stubGmailSession(ext, [{ id: ID, raw: message.raw }], RECORDS)
    await clearProvingQueue(ext)

    const page = await ext.context.newPage()
    page.on("console", (m) => console.log(`  [page] ${m.text()}`))
    page.on("pageerror", (e) => console.log(`  [page error] ${e.message}`))
    await page.goto(
      `chrome-extension://${ext.extensionId}/pay.html?threads=4#${encodeURIComponent(ID)}`,
    )

    await expect(page.locator("#rows")).toBeVisible()
    expect(await page.locator("#title").textContent()).toBe(INVOICE.payee)
    expect(await page.locator("#amount").textContent()).toBe(`${INVOICE.currency} ${INVOICE.total}`)
    await expect(page.locator("#pay-service")).toBeVisible({ timeout: 60_000 })

    await page.locator("#pay-service").click()
    // The press waits for the invoice proof before the transfer is created for its figures.
    await settle(page, "#pay-service-status", /^Transfer created/, 25 * 60_000)

    const details = await rows(page, "details-rows")
    const card = await rows(page, "rows")
    console.log(`  details: ${JSON.stringify(details, null, 2)}`)
    expect(details["Transfer"]).toMatch(/\S/)
    expect(details["Fund"]).toMatch(/^\d+(\.\d+)? \w+ on \w+$/)
    expect(details["Deposit address"]).toMatch(/^0x[0-9a-fA-F]{40}$/)
    expect(card["Pays to"]?.replace(/\s/g, "")).toBe(INVOICE.iban)
    expect(card["Holder"]).toMatch(/^(Match|Close match)$/)
  } finally {
    await ext.close()
  }
})
