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
 * and the assertions below check the page says so, and that the page claims nothing the payout
 * circuit does not publish.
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
      out[cells[i]!.textContent ?? ""] = cells[i + 1]!.textContent ?? ""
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
    expect(await page.locator("#title").textContent()).toBe(
      `Pay ${INVOICE.currency} ${INVOICE.total}`,
    )
    const card = await rows(page, "rows")
    expect(card["Payee"]).toBe(INVOICE.payee)
    expect(card["Pays to"]?.replace(/\s/g, "")).toBe(INVOICE.iban)

    // ---- the press ----------------------------------------------------------------------------
    // One button. No invoice service answers here, so the page says so and carries on: the read
    // has already queued the leaves, and the payout is proved over a delivery the page signs.
    await page.locator("#pay-service").click()

    // ---- the leaves ---------------------------------------------------------------------------
    // The status is the done signal; the rows are what it wrote.
    await settle(page, "#prove-status", /entirely in this browser/, 20 * 60_000)
    await expect(page.locator("#prove-rows")).toContainText("Covers the signed body")
    const treeMs = Date.now() - treeStarted
    const leaves = await rows(page, "prove-rows")
    console.log(`  leaves: ${JSON.stringify(leaves, null, 2)}`)

    // The one thing that makes it a proof about the SIGNED bytes.
    expect(leaves["Covers the signed body"]).toMatch(/^yes/)
    expect(leaves["Account it read"]).toMatch(/^IBAN/)

    // ---- the payout half ----------------------------------------------------------------------
    // Started by the page the moment the leaves landed, so its clock is the leaves' end.
    const payoutStarted = Date.now()
    // Progress rather than a frozen page: every line `settle` prints is one the reader saw.
    await settle(page, "#payout-status", /entirely in this browser/, 15 * 60_000)
    await expect(page.locator("#payout-rows")).toContainText("Delivery")
    const payoutMs = Date.now() - payoutStarted
    await expect(page.locator("#standin")).toBeVisible()
    expect(await page.locator("#standin h2").textContent()).toMatch(/signed here, not by Bridge/i)
    const payout = await rows(page, "payout-rows")
    console.log(`  payout: ${JSON.stringify(payout, null, 2)}`)

    // Before the assertions, so a run that disagrees still reports what it cost.
    console.log(
      JSON.stringify(
        {
          threads: THREADS,
          message: `${message.shape}, ${message.raw.length} bytes`,
          signedBytes: leaves["Signed bytes"],
          leafProof: leaves["Proof size"],
          treeMs,
          payoutTiming: payout["Timing"],
          payoutMs,
          chainMs: Date.now() - chainStarted,
        },
        null,
        2,
      ),
    )

    // Said in the page, not only in this test: the key is the browser's, so the proof is about the
    // mechanism and not about a provider.
    expect(payout["Delivery"]).toBe("SIGNED HERE, NOT BY BRIDGE")
    expect(payout["Its key"]).toContain("this browser's own bridge_key_hash")
    expect(payout["Intent"]).toMatch(/^standin-[0-9a-f]{12}, minted here$/)

    // ---- the join -----------------------------------------------------------------------------
    expect(payout["Account"]).toBe("agrees")
    expect(payout["Reference"]).toMatch(/^agrees/)
    // The invoice side is the leaves' own published account, not one hashed from the card.
    expect(payout["Invoice account"]).toContain("published by the leaves")
    // The payee's side, read out of the signed destination inside the proof, held to the leaves'.
    expect(payout["Pays amount"]).toMatch(/published by the payout proof$/)
    expect(payout["Invoice amount"]).toContain("published by the leaves")
    expect(payout["Amount"]).toBe("agrees")
    expect(payout["Currency"]).toBe("agrees")

    // ---- what the page says it covers ---------------------------------------------------------
    const covers = await page.$$eval("#covers li", (items) =>
      items.map((li) => ({
        proved: !li.classList.contains("not"),
        text: li.textContent?.replace(/\s+/g, " ").trim() ?? "",
      })),
    )
    console.log(`  covers: ${JSON.stringify(covers, null, 2)}`)
    const said = (head: string) => covers.find((c) => c.text.startsWith(head))
    expect(said("The signed body.")?.proved).toBe(true)
    expect(said("The account the signed bytes name.")?.proved).toBe(true)
    expect(said("That both proofs name one account.")?.proved).toBe(true)
    expect(said("Not the supplier's signature here.")?.proved).toBe(false)
    expect(said("Not that Bridge signed anything.")?.proved).toBe(false)
    expect(said("What the payee receives.")?.proved).toBe(true)
    expect(said("That the payout pays the figure the invoice's proof found.")?.proved).toBe(true)
    expect(said("That the payout pays in the currency the invoice reads.")?.proved).toBe(true)
    expect(said("Not the deposit.")?.proved).toBe(false)
  } finally {
    await ext.close()
  }
})
