/**
 * A legacy email-locked escrow for the browser suite, seeded through
 * `packages/sdk/test/sandbox/legacyEmailEscrow.ts` as the browser wallet's OWN account. The suite
 * hands the helper what the wallet keeps in this browser — the cached master secret key and the
 * virtual authenticator's passkey private key — so the SDK rebuilds the same account and funds
 * the escrow from it. Email paylinks are off, so the wallet only reads the escrow and, past the
 * claim window, reclaims it through its own history sheet; the helper never refunds.
 */
import { spawn, type ChildProcess } from "node:child_process"
import { createInterface } from "node:readline"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import type { Page } from "@playwright/test"
import { readAccountStorage, type VirtualAuthenticator } from "./browser"

const SDK_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "../../../sdk")
const EVENT_PREFIX = "E2E_EVENT "
/**
 * The seed funds the account through the coordinator and proves a sponsored deposit. Sized to fit
 * inside what the payments suite has left after its direct legs, under the shared-stack runner's
 * per-suite kill.
 */
const SEED_TIMEOUT_MS = 420_000
const STATUS_TIMEOUT_MS = 60_000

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
  /** The escrow's bound sender: the browser wallet's account. */
  sender: string
  tokenAddress: string
}

type HelperEvent =
  | ({ event: "seeded" } & SeededLegacyEmailEscrow)
  | { event: "status"; spent: boolean }
  | { event: "error"; message: string }

/** The wallet's own key material, read out of the browser it was onboarded in. */
async function walletMaterial(page: Page, authenticator: VirtualAuthenticator) {
  const cache = await page.evaluate(() => {
    const raw = localStorage.getItem("webwallet.msk")
    return raw ? (JSON.parse(raw) as { msk: string }) : null
  })
  if (!cache?.msk) throw new Error("The wallet has no cached master secret key to seed with")
  const { credentials } = await authenticator.cdp.send("WebAuthn.getCredentials", {
    authenticatorId: authenticator.authenticatorId,
  })
  const credential = credentials.find((c) => c.privateKey)
  if (!credential) throw new Error("The virtual authenticator holds no passkey to seed with")
  return { msk: cache.msk, passkeyPrivateKeyPkcs8: credential.privateKey }
}

export class LegacyEmailEscrow {
  private constructor(
    private readonly child: ChildProcess,
    private readonly events: AsyncGenerator<HelperEvent>,
    readonly escrow: SeededLegacyEmailEscrow,
  ) {}

  /**
   * Seed the escrow from the wallet's own account; resolves once its deposit mined. `address` is
   * the wallet's address, which the rebuilt account must derive exactly.
   */
  static async seed(
    page: Page,
    authenticator: VirtualAuthenticator,
    address: string,
  ): Promise<LegacyEmailEscrow> {
    const material = await walletMaterial(page, authenticator)
    const child = spawn("pnpm", ["exec", "tsx", "test/sandbox/legacyEmailEscrow.ts"], {
      cwd: SDK_DIR,
      env: process.env,
      stdio: ["pipe", "pipe", "inherit"],
    })
    const events = readEvents(child)
    let seeded: Extract<HelperEvent, { event: "seeded" }>
    try {
      child.stdin!.write(`${JSON.stringify({ ...material, expectedAddress: address })}\n`)
      seeded = await nextEvent(events, "seeded", SEED_TIMEOUT_MS)
    } catch (error) {
      // No instance exists yet to close it: a seed that failed or stalled must not outlive the test.
      child.kill("SIGKILL")
      throw error
    }
    const { event: _event, ...escrow } = seeded
    if (escrow.sender.toLowerCase() !== address.toLowerCase()) {
      child.kill("SIGKILL")
      throw new Error(`Seeded escrow is bound to ${escrow.sender}, not the wallet's ${address}`)
    }
    return new LegacyEmailEscrow(child, events, escrow)
  }

  /** Whether the escrow's single spend has happened, read from the nullifier tree. */
  async spent(): Promise<boolean> {
    this.child.stdin!.write("status\n")
    return (await nextEvent(this.events, "status", STATUS_TIMEOUT_MS)).spent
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
  if (value.event !== kind) {
    throw new Error(`Legacy email escrow: expected ${kind}, got ${value.event}`)
  }
  return value as Extract<HelperEvent, { event: K }>
}

/**
 * The row an older build stored for this escrow on the creator's device: the sent-paylink row
 * with its link, secret, fallback secret and the creator's own account, written straight into
 * the account-scoped transaction storage the way `TransactionStorage` persists it. Read back on
 * the next load.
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
      obsidionAccountAddress: e.sender,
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

/** The stored row for the escrow, by its funding tx, as the wallet persists it now. */
export async function legacyEmailRow(
  page: Page,
  txHash: string,
): Promise<{ isRefunded?: boolean; refundTxHash?: string; paylink?: string } | null> {
  return readAccountStorage<
    { txHash?: string; isRefunded?: boolean; refundTxHash?: string; paylink?: string }[]
  >(page, "obsidion_transactions").then(
    (rows) => rows?.find((row) => row.txHash === txHash) ?? null,
  )
}
