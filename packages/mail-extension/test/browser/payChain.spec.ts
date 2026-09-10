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
 * The delivery the payout half proves over is signed by the page. It is not evidence about DUE, and
 * the assertions below check the page says so.
 */

import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { basename, dirname, join } from "node:path"
import { expect, test, type Page } from "@playwright/test"

import { INVOICE } from "../e2e/invoice.ts"
import { printedMessage } from "../e2e/message.ts"
import { DIST, loadExtension, PROFILE } from "./harness"

const THREADS = Number(process.env.PROVE_THREADS ?? 16)

const ID = "demo-printed"

/** The corpus records, as a resolver would answer them. */
const RECORDS = (
  JSON.parse(readFileSync(new URL("../fixtures/corpus/keys.json", import.meta.url), "utf8")) as {
    records: Record<string, string>
  }
).records

/**
 * Drops any profile that was registered against a different background bundle.
 *
 * Chrome keeps an extension's MV3 service worker across launches of a persistent profile, and a
 * rebuilt `dist/` does not replace it: the pages reload from disk, the worker does not. So `pnpm
 * build` alone is not enough to be sure of what ran, and a green run can be a measurement of the
 * previous build's worker. The profile is kept only while the bundle it was registered against is
 * still the one on disk — which is what keeps the 64 MiB CRS across runs of one build.
 */
function dropProfilesFromOtherBuilds(): void {
  const built = String(statSync(join(DIST, "background/index.js")).mtimeMs)
  const parent = dirname(PROFILE)
  const prefix = basename(PROFILE)
  for (const name of readdirSync(parent).filter((entry) => entry.startsWith(prefix))) {
    const profile = join(parent, name)
    const stamp = join(profile, "built-against")
    if (existsSync(stamp) && readFileSync(stamp, "utf8") === built) continue
    rmSync(profile, { recursive: true, force: true })
  }
  for (const profile of [PROFILE, `${PROFILE}-extension`]) {
    mkdirSync(profile, { recursive: true })
    writeFileSync(join(profile, "built-against"), built)
  }
}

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
  dropProfilesFromOtherBuilds()
  const ext = await loadExtension()
  const chainStarted = Date.now()
  try {
    await ext.worker.evaluate(
      ({ id, raw, records }) => {
        // The worker asks an open Gmail tab for the bytes. There is no Gmail here, so the tab is
        // answered from the fixture and every other step runs untouched.
        chrome.tabs.query = (async () => [
          { id: 1, active: true, url: "https://mail.google.com/" },
        ]) as unknown as typeof chrome.tabs.query
        chrome.tabs.sendMessage = (async (
          _tabId: number,
          request: { type: string; id?: string },
        ) => {
          if (request.type === "GMAIL_RAW" && request.id === id) return { ok: true, data: raw }
          if (request.type === "GMAIL_MESSAGES") return { ok: true, data: [{ id, threadId: id }] }
          return { ok: false, failure: "not-a-raw-message", error: `no message ${request.id}` }
        }) as unknown as typeof chrome.tabs.sendMessage

        // The selector's TXT record. The corpus keypair is published nowhere, so a real lookup
        // would report the selector as gone and the message as unsigned.
        const real = globalThis.fetch
        globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = typeof input === "string" ? input : (input as Request).url ?? String(input)
          if (!url.startsWith("https://dns.google/resolve")) return real(input, init)
          const name = new URL(url).searchParams.get("name") ?? ""
          const text = records[name]
          const body =
            text === undefined
              ? { Status: 3 }
              : { Status: 0, AD: false, Answer: [{ name, type: 16, data: `"${text}"` }] }
          return new Response(JSON.stringify(body), {
            headers: { "content-type": "application/json" },
          })
        }
      },
      { id: ID, raw: Buffer.from(message.raw).toString("base64"), records: RECORDS },
    )

    // The profile persists between runs, which is what keeps the CRS, and also what keeps the last
    // run's job. Proving from scratch is the measurement; reattaching to a stale record is not.
    await ext.worker.evaluate(async () => {
      const held = Object.keys(await chrome.storage.local.get(null))
      await chrome.storage.local.remove(held.filter((key) => key.startsWith("prove.")))
    })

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
    await page.goto(
      `chrome-extension://${ext.extensionId}/pay.html?threads=${THREADS}#${encodeURIComponent(ID)}`,
    )

    // ---- verify and read ----------------------------------------------------------------------
    await expect(page.locator("#rows")).toBeVisible()
    expect(await page.locator("#title").textContent()).toBe(
      `Pay ${INVOICE.currency} ${INVOICE.total}`,
    )
    const card = await rows(page, "rows")
    expect(card["Payee"]).toBe(INVOICE.domain)
    expect(card["Pays to"]?.replace(/\s/g, "")).toBe(INVOICE.iban)

    // ---- the leaves ---------------------------------------------------------------------------
    const treeStarted = Date.now()
    await page.locator("#prove").click()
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
    await expect(page.locator("#standin")).toBeVisible()
    expect(await page.locator("#standin h2").textContent()).toMatch(/signed here, not by DUE/i)

    const payoutStarted = Date.now()
    await page.locator("#payout").click()
    // Progress rather than a frozen page: every line `settle` prints is one the reader saw.
    await settle(page, "#payout-status", /entirely in this browser/, 15 * 60_000)
    await expect(page.locator("#payout-rows")).toContainText("Delivery")
    const payoutMs = Date.now() - payoutStarted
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
    expect(payout["Delivery"]).toBe("SIGNED HERE, NOT BY DUE")
    expect(payout["Its key"]).toContain("this browser's own due_key_hash")

    // ---- the join -----------------------------------------------------------------------------
    expect(payout["Account"]).toBe("agrees")
    expect(payout["Currency"]).toBe("agrees")
    expect(payout["Amount"]).toBe("agrees")
    // The invoice side is the leaves' own published account, not one hashed from the card.
    expect(payout["Invoice account"]).toContain("published by the leaves")
    expect(payout["It pays"]).toBe(`${INVOICE.total} ${INVOICE.currency}`)
  } finally {
    await ext.close()
  }
})
