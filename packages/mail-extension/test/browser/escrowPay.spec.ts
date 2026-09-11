/**
 * The pay page opens a real escrow: one press files the demo invoice with the invoice service,
 * quotes it, pays it at the quoted ceiling, and shows the wallet link. The escrow behind that link
 * is then read back off the sandbox chain.
 *
 * Needs the sandbox stack, the invoice service in sandbox mode with its depositor funded
 * (`pnpm sandbox:fund && pnpm start:sandbox` in packages/backend/invoice-scanner), and a built
 * extension. The Gmail tab and the DNS lookup are stubbed inside the extension's own worker as in
 * `payChain.spec.ts`, and the service answers the same corpus key from a file. Everything between
 * is production code: the page, the service, the SDK deposit, the chain.
 *
 * The press also queues the invoice proof. Nothing here waits for it: the service payment does not
 * need it, and the escrow is the assertion.
 */

import { spawnSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { expect, test, type Page } from "@playwright/test"

import { INVOICE } from "../e2e/invoice.ts"
import { printedMessage } from "../e2e/message.ts"
import { clearProvingQueue, loadExtension, stubGmailSession } from "./harness"

const SERVICE = new URL(process.env.INVOICE_SCANNER_ORIGIN ?? "http://localhost:8090").origin
const WALLET = new URL(process.env.INVOICE_SCANNER_WALLET_ORIGIN ?? "http://localhost:5173").origin
const SCANNER_DIR = fileURLToPath(new URL("../../../backend/invoice-scanner/", import.meta.url))

const ID = "demo-printed"

const RECORDS = (
  JSON.parse(readFileSync(new URL("../fixtures/corpus/keys.json", import.meta.url), "utf8")) as {
    records: Record<string, string>
  }
).records

/** What `pnpm sandbox:inspect` prints for a link. Mirrors `scripts/inspectEscrow.ts`. */
interface Inspection {
  escrowAddress: string
  initialized: boolean
  claimed: boolean
  deposit: { txHash: string; status: string | null }
  tokenDecimals: number
  note: { amount: string; status: string; claimableFrom: number; claimableUntil: number } | null
  noteError: string | null
}

function inspect(url: string): Inspection {
  const run = spawnSync("pnpm", ["sandbox:inspect", url], {
    cwd: SCANNER_DIR,
    encoding: "utf8",
    timeout: 5 * 60_000,
  })
  const line = run.stdout.split("\n").find((l) => l.startsWith("ESCROW: "))
  if (run.status !== 0 || !line) {
    throw new Error(`sandbox:inspect failed (${run.status}):\n${run.stdout}\n${run.stderr}`)
  }
  return JSON.parse(line.slice("ESCROW: ".length)) as Inspection
}

/** "101.95" at 6 decimals is "101950000". */
function baseUnits(human: string, decimals: number): string {
  const [whole, fraction = ""] = human.split(".")
  return (
    BigInt(whole!) * 10n ** BigInt(decimals) +
    BigInt(fraction.padEnd(decimals, "0") || "0")
  ).toString()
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

test("the pay page opens a funded escrow through the service", async () => {
  // Before the browser: a service without its depositor refuses every payment, and the page's
  // wording of that refusal would be the only finding.
  const health = (await (await fetch(`${SERVICE}/health`)).json()) as {
    lanes: Record<string, string>
  }
  console.log(`  escrow lane: ${health.lanes.escrow}`)
  expect(health.lanes.escrow).not.toMatch(/^unwired/)

  const message = printedMessage()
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
    await settle(page, "#pay-service-status", /Escrow opened/, 5 * 60_000)
    const payMs = Date.now() - pressed

    const details = await rows(page, "details-rows")
    console.log(`  details: ${JSON.stringify(details, null, 2)}`)
    expect(details["Intent"]).toMatch(/\S/)
    // A wallet payment has no payout to prove.
    await expect(page.locator("#payout-status")).toBeHidden()

    await expect(page.locator("#pay-service-link")).toBeVisible()
    const link = (await page.locator("#pay-service-url").textContent())?.trim() ?? ""
    const url = new URL(link)
    expect(url.origin).toBe(WALLET)
    expect(url.pathname).toBe("/claim")
    expect(url.hash.length).toBeGreaterThan(1)

    // ---- the chain -----------------------------------------------------------------------------
    const escrow = inspect(link)
    console.log(JSON.stringify({ link, escrow, payMs, totalMs: Date.now() - started }, null, 2))
    // Mined; on a sandbox that has proven the block by the time this reads, `proven`.
    expect(["success", "proven"]).toContain(escrow.deposit.status)
    expect(escrow.initialized).toBe(true)
    expect(escrow.claimed).toBe(false)
    expect(escrow.noteError).toBeNull()
    expect(escrow.note?.amount).toBe(baseUnits(INVOICE.total, escrow.tokenDecimals))
    expect(escrow.note?.status).toBe("claimable")
  } finally {
    await ext.close()
  }
})
