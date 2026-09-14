/**
 * The pay page pays one invoice, end to end, against a real sandbox.
 *
 * One press files the demo invoice with the invoice service, quotes it, and asks Bridge for a
 * transfer to the account the invoice prints. The page then proves Bridge's signed delivery in the
 * browser, holds that proof against the invoice's own leaves, and hands both to the service, which
 * sends ONE transaction: it funds an escrow whose address commits to this payment and claims it to
 * the deposit address Bridge named. The page resolves as soon as that transaction is sent.
 *
 * Needs the sandbox stack, the invoice service in sandbox mode with its depositor funded
 * (`pnpm sandbox:fund && pnpm start:sandbox` in packages/backend/invoice-scanner), and a built
 * extension. The Gmail tab and the DNS lookup are stubbed inside the extension's own worker as in
 * `payChain.spec.ts`, and the service answers the same corpus key from a file. Everything between
 * is production code: the page, both proofs, the service, the escrow, the chain.
 *
 * The last check is L1's own: the deposit address holds exactly the source amount Bridge asked for,
 * read straight off the token the manifest names, over JSON-RPC.
 */

import { readFileSync } from "node:fs"
import { expect, test, type Page } from "@playwright/test"

import { INVOICE, INVOICE_LINES_FILED } from "../e2e/invoice.ts"
import { printedMessage } from "../e2e/message.ts"
import { clearProvingQueue, loadExtension, stubGmailSession } from "./harness"

const SERVICE = new URL(process.env.INVOICE_SCANNER_ORIGIN ?? "http://localhost:8090").origin
const PROFILE_URL = process.env.INVOICE_SCANNER_CONFIG_PROFILE_URL

/** Per run: an invoice is spent once, so a rerun needs a freshly signed copy. */
const ID = `demo-printed-${Date.now()}`

/** L1 releases when the burn's epoch is proven and a processor finalizes it. */
const RELEASE_TIMEOUT_MS = 15 * 60_000

const RECORDS = (
  JSON.parse(readFileSync(new URL("../fixtures/corpus/keys.json", import.meta.url), "utf8")) as {
    records: Record<string, string>
  }
).records

/** "101.95" at 6 decimals is "101950000". */
function baseUnits(human: string, decimals: number): bigint {
  const [whole, fraction = ""] = human.split(".")
  if (fraction.length > decimals) throw new Error(`${human} has more places than ${decimals}`)
  return BigInt(whole!) * 10n ** BigInt(decimals) + BigInt(fraction.padEnd(decimals, "0") || "0")
}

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
    if (/refused|Stopped|No invoice service|Not sent|Not funded/i.test(text)) {
      throw new Error(`${selector}: ${text}`)
    }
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

/** One `eth_call`, hand-encoded: this package carries no chain client, and two selectors need none. */
async function ethCall(rpc: string, to: string, data: string): Promise<bigint> {
  const answer = await fetch(rpc, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "eth_call",
      params: [{ to, data }, "latest"],
    }),
  })
  const body = (await answer.json()) as { result?: string; error?: { message: string } }
  if (!body.result) throw new Error(`eth_call ${data.slice(0, 10)} failed: ${body.error?.message}`)
  return BigInt(body.result)
}

/** The token the manifest names, and what an address holds of it, read by this run alone. */
async function l1Balance(address: string): Promise<{ balance: bigint; decimals: number }> {
  if (!PROFILE_URL) throw new Error("INVOICE_SCANNER_CONFIG_PROFILE_URL is not set")
  const profile = (await (await fetch(PROFILE_URL)).json()) as {
    current: string
    versions: Record<string, { l1RpcUrl: string; oxide: { manifestUrl: string } }>
  }
  const version = profile.versions[profile.current]!
  const manifest = (await (await fetch(version.oxide.manifestUrl)).json()) as {
    shared: { token: string }
  }
  const token = manifest.shared.token
  // balanceOf(address) and decimals().
  const padded = address.replace(/^0x/, "").toLowerCase().padStart(64, "0")
  const [balance, decimals] = await Promise.all([
    ethCall(version.l1RpcUrl, token, `0x70a08231${padded}`),
    ethCall(version.l1RpcUrl, token, "0x313ce567"),
  ])
  return { balance, decimals: Number(decimals) }
}

test("the pay page pays an invoice to its bank account, in one transaction", async () => {
  // Before the browser: a service without its depositor refuses every payment, and the page's
  // wording of that refusal would be the only finding.
  const health = (await (await fetch(`${SERVICE}/health`)).json()) as {
    lanes: Record<string, string>
  }
  console.log(`  escrow lane: ${health.lanes.escrow}`)
  expect(health.lanes.escrow).not.toMatch(/^unwired/)

  // The filed remittance block: every line a payout provider files an account under, so the
  // invoice is payable to the bank account it prints rather than to a wallet.
  const message = printedMessage(INVOICE_LINES_FILED, ID)
  const ext = await loadExtension()
  const started = Date.now()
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

    const pressed = Date.now()
    await page.locator("#pay-service").click()
    // The invoice proof first, then the transfer for its figures, then the payout proof in this
    // browser, then the one transaction.
    await settle(page, "#pay-service-status", /Transfer created/, 25 * 60_000)
    await settle(page, "#payout-status", /Payout proved/, 25 * 60_000)
    await settle(page, "#step-funded .step-line", /Sent, tx 0x[0-9a-f]+/i, 25 * 60_000)
    const payMs = Date.now() - pressed

    const details = await rows(page, "details-rows")
    console.log(`  details: ${JSON.stringify(details, null, 2)}`)
    expect(details["Intent"]).toMatch(/\S/)
    expect(details["Escrow tx"]).toMatch(/^0x[0-9a-f]+$/i)
    expect(details["Escrow"]).toMatch(/^0x[0-9a-f]+$/i)
    const toAddress = details["Deposit address"] ?? ""
    expect(toAddress).toMatch(/^0x[0-9a-fA-F]{40}$/)
    // "313.76 USDC on ethereum"
    const fund = /^([\d.]+) (\w+) on (\w+)$/.exec(details["Fund"] ?? "")
    expect(fund, `unreadable fund row: ${details["Fund"]}`).toBeTruthy()

    // The invoice's own link is not part of this: the supplier is paid at their bank.
    await expect(page.locator("#pay-service-link")).toBeHidden()

    // ---- L1 ------------------------------------------------------------------------------------
    const { decimals } = await l1Balance(toAddress)
    const expected = baseUnits(fund![1]!, decimals)
    const deadline = Date.now() + RELEASE_TIMEOUT_MS
    let balance = 0n
    while (Date.now() < deadline) {
      balance = (await l1Balance(toAddress)).balance
      if (balance >= expected) break
      await page.waitForTimeout(5_000)
    }
    console.log(
      JSON.stringify(
        { escrow: details["Escrow"], tx: details["Escrow tx"], toAddress, balance: balance.toString(), expected: expected.toString(), payMs, totalMs: Date.now() - started },
        null,
        2,
      ),
    )
    expect(balance, `${toAddress} holds ${balance}, Bridge asked for ${expected}`).toBe(expected)
  } finally {
    await ext.close()
  }
})
