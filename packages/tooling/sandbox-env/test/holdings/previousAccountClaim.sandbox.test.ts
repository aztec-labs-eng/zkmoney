// A Savings move the one-key account burned, whose deposit lands after a backup passkey add switched
// the wallet to its two-key account, on the running sandbox: the settle pass claims it for the
// one-key account its deposit opens to, in the PXE that holds both.
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { SkyEscrowHolding } from "@obsidion/core/oxide"
import {
  bindRail,
  createMoveStore,
  createWithdrawals,
  memoryBackend,
  memoryStore,
  openDatabase,
  savingsHoldings,
  settlePass,
  skyEscrowRoutes,
  type MovesAccount,
} from "@obsidion/front-core/headless"
import { EcdsaK256AlphaAuthProvider, readPortalDeposits, registerBroadcaster } from "@obsidion/sdk"
import type { ObsidionAccount } from "@obsidion/sdk"
import { bytesToHex, type Address } from "viem"
import { generatePrivateKey } from "viem/accounts"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { createAccount, openAccount, type OpenedAccount } from "../../scripts/holdings/account"
import { nodeAccount } from "../../scripts/holdings/nodeAccount"
import { readServed, servedProfileUrl } from "../../scripts/holdings/served"
import { depositSandboxToken, fundedDepositorKey } from "../../scripts/lib/sandboxTokenDeposit"

const AMOUNT = 10n * 10n ** 18n
/** What the move's burn and run left on chain; a move whose deposit is seen reads none of them. */
const ESCROW = `0x${"e5".repeat(20)}` as const
const WITHDRAWAL_ID = `0x${"1d".repeat(32)}` as const
const BURN_TX = `0x${"bb".repeat(32)}`

const served = await readServed(servedProfileUrl())
const sky = served.holdings.holdings.filter((h): h is SkyEscrowHolding => h.rail === "skyEscrow")
const found = savingsHoldings(served.holdings, served.listed).find(
  (h): h is SkyEscrowHolding => h.rail === "skyEscrow",
)
if (!found) throw new Error("the sandbox serves no Sky escrow holding")
const holding = found

const stateDir = mkdtempSync(join(tmpdir(), "holdings-previous-"))
let opened: OpenedAccount | undefined
let oneKey: ObsidionAccount | undefined
const twoKey = () => {
  if (!opened) throw new Error("the two-key account did not open")
  return opened
}
const previous = () => {
  if (!oneKey) throw new Error("the one-key account is not registered")
  return oneKey
}

beforeAll(async () => {
  const env = { stateDir, served }
  await createAccount(env, "two-key")
  opened = await openAccount(env, "two-key")
  // The one-key account: the same master secret under another key, registered in the same PXE.
  const signer = Buffer.from(generatePrivateKey().slice(2), "hex")
  oneKey = await opened.wallet.createObsidionAccount(
    Fr.fromString(opened.stored.masterSecret),
    new EcdsaK256AlphaAuthProvider(signer),
  )
})

afterAll(async () => {
  try {
    await opened?.close()
  } finally {
    rmSync(stateDir, { recursive: true, force: true })
  }
})

describe("a Savings move burned before a backup passkey add switched the account", () => {
  it("is claimed for the one-key account its deposit opens to", async () => {
    const { l1, l1RpcUrl, wallet, advance } = twoKey()
    const recipient = previous().getAddress()
    const db = openDatabase(memoryBackend())
    const moves = createMoveStore(db)
    const withdrawals = createWithdrawals({ db, now: Date.now })
    const routes = skyEscrowRoutes({
      l1,
      broadcaster: (address) => registerBroadcaster(wallet, wallet.contractService, address),
    })
    const live = memoryStore<ReadonlySet<string>>(new Set())
    const account: MovesAccount = {
      ...nodeAccount({ opened: twoKey(), sky, vaults: [], withdrawals, live, now: Date.now }),
      previousAccount: async () => recipient,
    }
    // A move out of Savings: its run deposits Main's token to the commitment the burn named.
    const nonce = bytesToHex(crypto.getRandomValues(new Uint8Array(32)))
    const { recipient: secret } = account.salts(nonce, "skyEscrow")
    const recipientCommitment = await routes.commitment(secret, recipient)
    const portal = holding.base.portal as Address
    const from = await l1.getBlockNumber({ cacheTime: 0 })
    await depositSandboxToken({
      l1RpcUrl,
      node: wallet.node,
      token: holding.base.underlying as Address,
      portal,
      depositorKey: await fundedDepositorKey(l1RpcUrl),
      recipient,
      amount: AMOUNT,
      secret,
      advance,
    })
    const to = await l1.getBlockNumber({ cacheTime: 0 })
    const [deposit] = await readPortalDeposits(l1, [portal], [recipientCommitment], from, to)
    if (!deposit) throw new Error("the portal shows no deposit to the move's commitment")
    const { timestamp } = await l1.getBlock({ blockNumber: deposit.blockNumber })
    const landed = {
      inboxIndex: deposit.index,
      amount: deposit.amount,
      messageKey: deposit.key,
      at: Number(timestamp) * 1000,
    }

    // The two-key account cannot claim it: the claim every pass made before the fix.
    const own = { ...landed, secret, recipient: account.address }
    await expect(account.claim(holding.base, own)).rejects.toThrow()

    // The move as the one-key session left it, its deposit seen. Its burn and run are the holdings
    // suite's.
    const id = "move-before-switch"
    await moves.apply(id, {
      type: "replayed",
      record: {
        id,
        rail: "skyEscrow",
        escrow: { factory: holding.escrow.factory as Address, address: ESCROW, tip: 0n },
        holdingId: holding.id,
        direction: "out",
        amount: AMOUNT,
        nonce,
        recipientCommitment,
        scanFrom: from,
        phase: "depositSeen",
        startTime: landed.at,
        deposit: landed,
        withdrawalId: WITHDRAWAL_ID,
        replayedFrom: BURN_TX,
      },
    })
    const main = await twoKey().tokenService(holding.base)
    const before = { oneKey: await main.getBalance(previous()), twoKey: await main.getBalance() }

    const ports = {
      rails: memoryStore([bindRail({ routes, holdings: [holding], listed: new Set([holding.id]) })])
        .readonly,
      account,
    }
    const deps = { db, moves, withdrawals, now: Date.now, activeSince: Date.now }
    await settlePass(
      { ...deps, refreshBalance: async () => undefined },
      ports,
      new AbortController().signal,
    )

    expect(await moves.get(id)).toMatchObject({ phase: "claimed" })
    expect(await main.getBalance(previous())).toBe(before.oneKey + landed.amount)
    expect(await main.getBalance()).toBe(before.twoKey)
  })
})
