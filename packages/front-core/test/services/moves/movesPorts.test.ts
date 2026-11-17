import { Fr } from "@aztec-labs/aztec.js/fields"
import type {
  ClaimSponsorContext,
  ContractService,
  ObsidionAccount,
  ObsidionWallet,
  TokenService,
} from "@obsidion/sdk"
import type { Address, Hex, PublicClient } from "viem"
import { describe, expect, it } from "vitest"
import {
  movesPorts,
  type MoveSponsorKit,
  type MovesPlatform,
} from "../../../src/core/services/moves/movesPorts"
import type { BurnRequest } from "../../../src/core/services/moves/types"
import { openDatabase } from "../../../src/engine/database"
import { memoryBackend } from "../../../src/engine/memoryBackend"
import { createOperations } from "../../../src/engine/operations"
import { createProver } from "../../../src/engine/prover"
import { fixed } from "../../../src/engine/service"
import { memoryStore } from "../../../src/engine/store"
import { createWithdrawals } from "../../../src/engine/withdrawals"

const RECOVERY = `0x${"aa".repeat(20)}` as Address
const TARGET = `0x${"7e".repeat(20)}` as Address
const MAIN = `0x${"a1".repeat(20)}` as Address
const SAVINGS = `0x${"5a".repeat(20)}` as Address
const HASH = `0x${"11".repeat(32)}` as Hex
const CALL = { to: `0x${"c0".repeat(20)}` as Address, data: "0x01" as Hex }
const NONE = memoryStore({ records: [], loaded: true, failed: false }).readonly
const L1 = { chain: "l1" } as unknown as PublicClient
const AMOUNT = 25n * 10n ** 18n
const SPONSOR = { railId: 2 } as unknown as ClaimSponsorContext
const PROOF_FAILED = new Error("proof failed")
const summaryOf = (route: string, amount: bigint) => `${route} ${amount}`
const SKY = {
  factory: `0x${"fa".repeat(20)}`,
  recipientCommitment: `0x${"01".repeat(32)}`,
  recoveryCommitment: `0x${"02".repeat(32)}`,
  relayerTip: 1n,
  nonce: "0x01",
}

/**
 * The account's moves over in-memory stores and a platform that keeps each L1 send, each sponsor
 * it notes, and each kit it sponsors. The account holds `balance` on every bridge; each portal
 * caps a burn at `cap`.
 */
function open({
  mined = true,
  locked = false,
  balance = AMOUNT,
  cap = AMOUNT,
  burnFails = false,
} = {}) {
  const sent: unknown[] = []
  const noted: ClaimSponsorContext[] = []
  const kits: MoveSponsorKit[] = []
  const platform: MovesPlatform<string> = {
    secretKey: async () => (locked ? undefined : new Fr(1n)),
    l1: () => L1,
    recoverer: async (l1) => {
      if (l1 !== L1) throw new Error("not the platform's L1")
      return {
        account: RECOVERY,
        secret: new Fr(1n),
        signAccount: async (account, digest) => `${account}${digest.slice(2)}` as Hex,
      }
    },
    l1Exit: async (title, paid, watch) => ({
      sendTransaction: async (to, data) => {
        sent.push({ title, paid, watch, to, data })
        return HASH
      },
      waitForReceipt: async () => mined,
    }),
    sponsoring: (kit) => {
      kits.push(kit)
      return {
        sponsor: async () => SPONSOR,
        sponsorMined: (sponsor) => void noted.push(sponsor),
      }
    },
    assertWithinLimit: (direction, amount, limit) => {
      if (amount > limit)
        throw Object.assign(new Error("over the cap"), { refused: [direction, amount, limit] })
    },
    copy: {
      summary: (route, amount) => summaryOf(route, amount),
      savings: "savings",
      main: "main",
      recover: { title: "recover", label: "recovered" },
      run: { title: "run", label: "escrow" },
    },
  }
  const token = {
    setTeeSigner: () => undefined,
    getBalance: async () => balance,
    fetchTokenInformation: async () => ({ symbol: "DAI", decimals: 18 }),
    exitToL1PrivateSponsored: async () => {
      if (burnFails) throw PROOF_FAILED
      return { txHash: HASH, blockNumber: 7 }
    },
  } as unknown as TokenService
  const account = {
    getAddress: () => "account",
    getCompleteAddress: () => "account",
  } as unknown as ObsidionAccount
  const wallet = {
    networkId: "0xnet",
    node: {
      getTxReceipt: async () => {
        throw new Error("offline")
      },
    },
  } as unknown as ObsidionWallet
  const contractService = {} as ContractService
  const db = openDatabase(memoryBackend())
  const now = () => 5_000
  const session = {
    wallet: fixed("wallet", wallet),
    account: fixed("account", account),
    token: fixed("token", token),
    contractService: fixed("contractService", contractService),
    withdrawals: createWithdrawals({ db, now }),
    operations: createOperations({ db, now }),
    db,
    wake: () => undefined,
    withdrawalTracker: { name: "withdrawalTracker" },
    moves: { view: NONE },
    balances: NONE,
    sighted: memoryStore(false).readonly,
    page: {
      now,
      prover: createProver({ now }),
      config: { holdings: undefined, network: "sandbox", l1ChainId: 1 },
      tokenServices: () => fixed("savingsToken", token),
      chain: {
        holdings: { read: async () => ({ holdings: [], rejected: [] }) },
        oxideTuple: { read: async () => ({ portal: MAIN }) },
        txAmountCap: () => ({ read: async () => cap }),
        teeSignerOfToken: async () => ({}),
      },
    },
    platform,
  } as unknown as Parameters<typeof movesPorts<string>>[0]
  const ports = movesPorts(session)
  const moves = async () => (await ports.ready()).account
  return { session, ports, moves, sent, noted, kits, wallet, account, contractService }
}

/** A burn of AMOUNT from the bridge at `portal` that pays a Sky escrow. */
const burnOf = (direction: "in" | "out", portal: Address, extra: Partial<BurnRequest> = {}) =>
  ({
    direction,
    source: { portal, l2Token: `${portal}-token`, tuple: {} },
    amount: AMOUNT,
    operationId: `op-${direction}`,
    withdrawalLocalId: `wd-${direction}`,
    holdingId: "sky",
    nonce: "0x01",
    target: TARGET,
    releaseTip: 1n,
    withdrawal: { escrow: { memo: { sky: SKY } } },
    ...extra,
  } as unknown as BurnRequest)

describe("movesPorts", () => {
  it("recovers as the platform's account and sends each L1 call on its channel, in its words", async () => {
    const { moves, sent } = open()
    const account = await moves()
    expect(account.recoveryAccount).toBe(RECOVERY)
    expect(await account.recovery.sign("0x22")).toBe(`${RECOVERY}22`)
    expect(await account.recovery.send(CALL, TARGET, "watch")).toBe(HASH)
    expect(await account.runRoute(CALL, TARGET)).toBe(HASH)
    expect(sent).toEqual([
      { title: "recover", paid: { label: "recovered", address: TARGET }, watch: "watch", ...CALL },
      { title: "run", paid: { label: "escrow", address: TARGET }, watch: undefined, ...CALL },
    ])
  })

  it("fails a send whose call reverted", async () => {
    const { moves } = open({ mined: false })
    await expect((await moves()).runRoute(CALL, TARGET)).rejects.toMatchObject({
      code: "tx.failed",
    })
  })

  it("fails the build while the key is locked", async () => {
    const { ports } = open({ locked: true })
    await expect(ports.ready()).rejects.toMatchObject({ code: "account.locked" })
    ports.close()
  })

  it.each([
    { name: "into Savings", request: burnOf("in", MAIN), route: "in", alias: "savings" },
    { name: "out of Savings", request: burnOf("out", SAVINGS), route: "out", alias: "main" },
    {
      name: "between vaults",
      request: burnOf("out", SAVINGS, {
        intoHoldingId: "vault",
        withdrawal: { multiStep: { executor: { address: TARGET } } } as never,
      }),
      route: "vaultSwap",
      alias: "savings",
    },
  ])("names a burn $name in the platform's words, sponsored for the account", async (c) => {
    const { moves, session, noted, kits, wallet, account, contractService } = open()
    expect(await (await moves()).burn(c.request)).toEqual({ txHash: HASH, blockNumber: 7 })
    const op = await session.operations.get(c.request.operationId)
    expect(op?.summary).toBe(summaryOf(c.route, AMOUNT))
    expect(await session.withdrawals.get(c.request.withdrawalLocalId)).toMatchObject({
      recipientAlias: c.alias,
      phase: "l2_mined",
    })
    expect(kits).toEqual([{ wallet, account, contractService }])
    expect(noted).toEqual([SPONSOR])
  })

  it("refuses a burn over its portal's cap before it reads the balance", async () => {
    const { moves, session } = open({ balance: 0n, cap: AMOUNT - 1n })
    const request = burnOf("in", MAIN)
    await expect((await moves()).burn(request)).rejects.toMatchObject({
      refused: [request.direction, AMOUNT, AMOUNT - 1n],
    })
    expect(await session.withdrawals.get(request.withdrawalLocalId)).toBeUndefined()
  })

  it("notes the sponsor only once the burn is mined", async () => {
    const { moves, session, noted } = open({ burnFails: true })
    const request = burnOf("in", MAIN)
    await expect((await moves()).burn(request)).rejects.toBe(PROOF_FAILED)
    expect(await session.withdrawals.get(request.withdrawalLocalId)).toMatchObject({
      phase: "failed",
    })
    expect(noted).toEqual([])
  })
})
