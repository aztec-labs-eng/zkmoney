/**
 * A legacy email-locked escrow for the browser suite, seeded and later reclaimed by its own SDK
 * account through `packages/sdk/test/sandbox/legacyEmailEscrow.ts`. The wallet under test only
 * reads the escrow: email paylinks are off, so the suite seeds what an older build left behind
 * rather than creating one through the product.
 */
import { spawn, type ChildProcess } from "node:child_process"
import { createInterface } from "node:readline"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import type { Page } from "@playwright/test"

const SDK_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "../../../sdk")
const EVENT_PREFIX = "E2E_EVENT "
/**
 * The seed funds an account through the coordinator and proves a sponsored deposit; the refund is
 * one more sponsored transaction. Both sit inside what the payments suite has left after its
 * direct legs, under the shared-stack runner's per-suite kill.
 */
const SEED_TIMEOUT_MS = 420_000
const REFUND_TIMEOUT_MS = 300_000

export interface SeededLegacyEmailEscrow {
  fragment: string
  secret: string
  fallbackSecret: string
  txHash: string
  /** Display units. */
  amount: string
  email: string
  fromClaimable: number
  untilClaimable: number
  refundableUntil: number
  sender: string
  tokenAddress: string
}

type HelperEvent =
  | ({ event: "seeded" } & SeededLegacyEmailEscrow)
  | { event: "refunded"; txHash: string }
  | { event: "error"; message: string }

export class LegacyEmailEscrow {
  private constructor(
    private readonly child: ChildProcess,
    private readonly events: AsyncGenerator<HelperEvent>,
    readonly escrow: SeededLegacyEmailEscrow,
  ) {}

  /** Seed the escrow; resolves once its deposit mined. */
  static async seed(): Promise<LegacyEmailEscrow> {
    const child = spawn("pnpm", ["exec", "tsx", "test/sandbox/legacyEmailEscrow.ts"], {
      cwd: SDK_DIR,
      env: process.env,
      stdio: ["pipe", "pipe", "inherit"],
    })
    const events = readEvents(child)
    let seeded: Extract<HelperEvent, { event: "seeded" }>
    try {
      seeded = await nextEvent(events, "seeded", SEED_TIMEOUT_MS)
    } catch (error) {
      // No instance exists yet to close it: a seed that failed or stalled must not outlive the test.
      child.kill("SIGKILL")
      throw error
    }
    const { event: _event, ...escrow } = seeded
    return new LegacyEmailEscrow(child, events, escrow)
  }

  /** The sender reclaims the escrow; valid only once its claim window has closed. */
  async refund(): Promise<{ txHash: string }> {
    this.child.stdin!.write("refund\n")
    const refunded = await nextEvent(this.events, "refunded", REFUND_TIMEOUT_MS)
    return { txHash: refunded.txHash }
  }

  async close(): Promise<void> {
    if (this.child.exitCode !== null) return
    this.child.stdin!.write("exit\n")
    await new Promise<void>((done) => {
      const timer = setTimeout(() => {
        this.child.kill("SIGKILL")
        done()
      }, 30_000)
      this.child.once("exit", () => {
        clearTimeout(timer)
        done()
      })
    })
  }
}

async function* readEvents(child: ChildProcess): AsyncGenerator<HelperEvent> {
  for await (const line of createInterface({ input: child.stdout! })) {
    if (!line.startsWith(EVENT_PREFIX)) continue
    yield JSON.parse(line.slice(EVENT_PREFIX.length)) as HelperEvent
  }
}

async function nextEvent<K extends HelperEvent["event"]>(
  events: AsyncGenerator<HelperEvent>,
  kind: K,
  timeoutMs: number,
): Promise<Extract<HelperEvent, { event: K }>> {
  const timeout = new Promise<never>((_, reject) =>
    setTimeout(
      () => reject(new Error(`Legacy email escrow: no ${kind} within ${timeoutMs}ms`)),
      timeoutMs,
    ),
  )
  const { value, done } = await Promise.race([events.next(), timeout])
  if (done || !value) throw new Error(`Legacy email escrow helper ended before ${kind}`)
  if (value.event === "error") throw new Error(`Legacy email escrow: ${value.message}`)
  if (value.event !== kind)
    throw new Error(`Legacy email escrow: expected ${kind}, got ${value.event}`)
  return value as Extract<HelperEvent, { event: K }>
}

/**
 * The row an older build stored for this escrow on the creator's device: the sent-paylink row with
 * its link, secret and fallback secret, written straight into the account-scoped transaction
 * storage the way `TransactionStorage` persists it. Read back on the next load.
 */
export async function seedLegacyEmailRow(
  page: Page,
  escrow: SeededLegacyEmailEscrow,
): Promise<void> {
  await page.evaluate((e) => {
    const id = localStorage.getItem("webwallet.storageId")
    if (!id) throw new Error("No account storage to seed the legacy row into")
    const key = `obsidion.${id}.obsidion_transactions`
    const rows = JSON.parse(localStorage.getItem(key) ?? "[]") as unknown[]
    rows.push({
      action: "Pay To Email",
      emailPaymentAction: "Pay To Email",
      flavor: "email",
      kind: "paylink-create",
      status: "success",
      timestamp: Date.now(),
      txHash: e.txHash,
      to: e.email,
      paylink: `${location.origin}/link#${e.fragment}`,
      payToEmailSecret: e.secret,
      fallbackSecret: e.fallbackSecret,
      tokenAddress: e.tokenAddress,
      fromClaimable: e.fromClaimable,
      untilClaimable: e.untilClaimable,
      refundableUntil: e.refundableUntil,
      token: {
        address: e.tokenAddress,
        name: "DAI",
        symbol: "DAI",
        decimals: 18,
        logo: "",
        amount: Number(e.amount),
        price: 1,
      },
      operationId: `legacy-email-${e.txHash.slice(2, 10)}`,
    })
    localStorage.setItem(key, JSON.stringify(rows))
  }, escrow)
}
