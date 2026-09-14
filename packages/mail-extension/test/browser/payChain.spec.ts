/**
 * The pay page's whole chain, in a real browser: verify, read, prove the leaves, prove the payout,
 * join.
 *
 * Nothing here reimplements a step. The extension is installed unpacked and `pay.html` is driven by
 * its buttons, so what runs is the page a payer sees. Two things the page cannot reach in a test are
 * stubbed INSIDE the extension's own service worker rather than replaced: the Gmail tab it fetches
 * the message from, and the DNS-over-HTTPS lookup that resolves the signing key. Everything between
 * them is production code.
 *
 * The message is the demo's `printed` shape, because the leaves can read an account and a total out
 * of it. That makes the invoice side of the join a PROVEN number rather than one this page hashed
 * from what it was shown, which is the comparison worth running.
 *
 * The delivery the payout half proves over is signed by the page. It is not evidence about Bridge,
 * and the assertions below check the page says so and keeps the score under 100.
 */

import { readFileSync } from "node:fs"
import { expect, test, type Page } from "@playwright/test"

import { INVOICE } from "../e2e/invoice.ts"
import { printedMessage } from "../e2e/message.ts"
import { clearProvingQueue, loadExtension, stubGmailSession } from "./harness"

const THREADS = Number(process.env.PROVE_THREADS ?? 16)

const ID = "demo-printed"

/** The corpus records, as a resolver would answer them. */
const RECORDS = (
  JSON.parse(readFileSync(new URL("../fixtures/corpus/keys.json", import.meta.url), "utf8")) as {
    records: Record<string, string>
  }
).records

/**
 * Waits on a status line, printing each new one and giving up the moment it names a failure.
 *
 * `toContainText` on the finished wording would sit through a refusal for the whole timeout and then
 * report a timeout, which says nothing about what went wrong.
 */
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
    if (/stopped|unavailable|cannot|Could not/i.test(text)) throw new Error(`${selector}: ${text}`)
    await page.waitForTimeout(2_000)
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

/** `#rows` read back as each label's value and mark. */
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

test("the pay page verifies, reads, proves both halves and joins them", async () => {
  const message = printedMessage()
  const ext = await loadExtension()
  const chainStarted = Date.now()
  try {
    await stubGmailSession(ext, [{ id: ID, raw: message.raw }], RECORDS)
    await clearProvingQueue(ext)

    // Pinned, the way the tree's own runs are: this host reports 192 cores and the figure worth
    // comparing against is a 16-thread one. The worker reuses a document that is already open.
    await ext.worker.evaluate(
      (url) =>
        chrome.offscreen.createDocument({
          url,
          reasons: ["WORKERS" as chrome.offscreen.Reason],
          justification: "pay page chain test",
        }),
      `prove.html?queue=1&threads=${THREADS}`,
    )

    const page = await ext.context.newPage()
    page.on("console", (m) => console.log(`  [page] ${m.text()}`))
    page.on("pageerror", (e) => console.log(`  [page error] ${e.message}`))
    // Reading the invoice is what starts proving it, and this page reads it on load, so the clock
    // starts here rather than at the button below.
    const treeStarted = Date.now()
    await page.goto(
      `chrome-extension://${ext.extensionId}/pay.html?threads=${THREADS}#${encodeURIComponent(ID)}`,
    )

    // ---- verify and read ----------------------------------------------------------------------
    await expect(page.locator("#rows")).toBeVisible()
    expect(await page.locator("#title").textContent()).toBe(INVOICE.payee)
    expect(await page.locator("#amount").textContent()).toBe(`${INVOICE.currency} ${INVOICE.total}`)
    const card = await rows(page, "rows")
    expect(card["Payee"]).toBe(INVOICE.payee)
    expect(card["Pays to"]?.replace(/\s/g, "")).toBe(INVOICE.iban)

    // ---- the press ----------------------------------------------------------------------------
    // One button. The press waits for the leaves, then finds no invoice service, says so and
    // carries on: the payout is proved over a delivery the page signs for the proved figures.
    await page.locator("#pay-service").click()
    await expect(page.locator("#pay-service-status")).toHaveText("Waiting on the invoice proof")

    // ---- the leaves ---------------------------------------------------------------------------
    // The lane is the done signal. It reads "proved" only when the leaves end at the signed body.
    await settle(page, "#prove-status", /^Invoice proved/, 20 * 60_000)
    const treeMs = Date.now() - treeStarted
    const proved = await marks(page)
    console.log(`  after the leaves: ${JSON.stringify(proved, null, 2)}`)
    // The account the leaves read is the one printed, and the total is the largest figure found.
    expect(proved["Pays to"]?.mark).toBe("proved")
    expect(proved["Amount"]?.mark).toBe("proved")

    // ---- the payout half ----------------------------------------------------------------------
    // Started by the page the moment the leaves landed, so its clock is the leaves' end.
    const payoutStarted = Date.now()
    await settle(page, "#payout-status", /^Payout proved/, 15 * 60_000)
    const payoutMs = Date.now() - payoutStarted
    const joined = await marks(page)
    const details = await rows(page, "details-rows")
    console.log(`  joined: ${JSON.stringify(joined, null, 2)}`)
    console.log(
      JSON.stringify(
        {
          threads: THREADS,
          message: `${message.shape}, ${message.raw.length} bytes`,
          treeMs,
          payoutMs,
          timings: details["Timings"],
          chainMs: Date.now() - chainStarted,
        },
        null,
        2,
      ),
    )

    // The key is the browser's, so the proof is about the mechanism and not about a provider, and
    // the page says so. A stand-in shows only once the join agreed on all four values.
    expect(joined["Payout"]).toEqual({ value: "Stand-in delivery", mark: "stand-in" })
    await expect(page.locator("#standin")).toHaveText("Payout: stand-in delivery, not Bridge")

    // ---- the score ----------------------------------------------------------------------------
    const score = (await page.locator("#score-value").textContent()) ?? ""
    const missing = await page.$$eval("#missing li", (items) =>
      items.map((li) => li.textContent ?? ""),
    )
    console.log(`  score: ${score}, missing: ${JSON.stringify(missing, null, 2)}`)
    expect(score).not.toBe("100%")
    expect(missing).toContain("Signature: checked by this browser, not proven")
    expect(missing).toContain("Payout: stand-in delivery, not Bridge")
    // The amount, its currency and the account are the escrow's own reading of the proof.
    expect(missing.some((line) => /^(Account|Amount|Currency):/.test(line))).toBe(false)
    expect(proved["Currency"]?.mark).toBe("proved")
    await expect(page.locator("#amount-source")).toHaveText("Proved from the email")
  } finally {
    await ext.close()
  }
})
