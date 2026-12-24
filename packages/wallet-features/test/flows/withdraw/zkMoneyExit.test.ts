/**
 * "Pay from zk.money" over the sdk's withdrawal source and relay client, on a fake chain. The
 * withdrawal records are the wallet's own, on memory. The name claim's run is a fake.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  createMoveStore,
  memoryBackend,
  openDatabase,
  refundedMoves,
  type OldVersionRefund,
  type OldVersionWithdrawal,
} from "@obsidion/front-core/headless"
import {
  MIGRATION_RELAY_EXPIRY_MARGIN_MS,
  MIGRATION_RESEND_AFTER_MS,
  MINIMUM_RELAYED_REFUND,
} from "@obsidion/sdk"
import {
  oldVersionWithdrawals,
  type WithdrawableSource,
} from "../../../src/flows/migration/oldVersionWithdraw"
import {
  getOldVersionWithdrawalStore,
  oldVersionRefundOffer,
  settleOldVersionWithdrawal,
} from "../../../src/flows/withdraw/oldVersionWithdrawals"
import { zkMoneyExit, type ZkMoneyExitPage } from "../../../src/flows/withdraw/zkMoneyExit"
import { addr, DAI } from "../../../../sdk/test/services/migration/frozenSourceFixture"
import {
  deposit,
  frozenWithdrawalFixture,
} from "../../../../sdk/test/services/migration/frozenWithdrawalFixture"
import {
  CHAIN_NOW,
  DEADLINE,
  NOW_MS,
  txHash,
} from "../../../../sdk/test/services/migration/migrationRailFixture"

const TO = addr("12")
const MAIN = addr("a1")
const SAVINGS = addr("a2")
const REQUEST = `0x${"0b".repeat(32)}` as const
const REQUEST_ID = expect.stringMatching(/^0x[0-9a-f]{64}$/)
/** The device's and Ethereum's time once a request sent at the start can no longer run. */
const EXPIRED_AFTER_MS = DEADLINE * 1000 - NOW_MS + MIGRATION_RELAY_EXPIRY_MARGIN_MS + 1_000
/** A refund asked of a relayer at the start, after `attempt` asks that expired. */
const asked = (attempt = 0): Partial<OldVersionRefund> => ({
  sentAt: NOW_MS,
  relay: { requestId: REQUEST, deadline: DEADLINE, attempt },
})
/** A refund an older build broadcast at the start. */
const BROADCAST: Partial<OldVersionRefund> = { sentAt: NOW_MS }
// Savings shares are worth twice their units here.
const usd = (ws: { savings: boolean }, amount: bigint) => (ws.savings ? 2n * amount : amount)

type Held = ReturnType<typeof deposit>[]

/** An account whose old Main holds `main` and whose old Savings holds `savings`. */
async function fixture(held: { main?: Held; savings?: Held } = {}) {
  const main = await frozenWithdrawalFixture(held.main ?? [deposit("m0", 30n * DAI)])
  // Both sources are the account's: Savings spends the allowance note Main's refund left.
  const savings = await frozenWithdrawalFixture(held.savings ?? [], { shared: main })
  const { chain } = main
  /** Ethereum: its clock, in seconds, and the refund id each of its transactions ran. */
  const l1 = { now: Number(CHAIN_NOW), ran: new Map<string, string>() }
  const client = {
    getBlockNumber: async () => 100n,
    getBlock: async () => ({ number: 100n, timestamp: BigInt(l1.now) }),
    getContractEvents: async ({ args }: { args: { nullifier: string[] } }) =>
      [...l1.ran]
        .filter(([, id]) => args.nullifier.includes(id))
        .map(([transactionHash]) => ({ transactionHash })),
  }
  const saved = new Map<string, string>()
  const storage = { unread: false }
  const account = {
    getItem: async (key: string) => {
      if (storage.unread) throw new Error("locked")
      return saved.get(key) ?? null
    },
    setItem: async (key: string, value: string) => void saved.set(key, value),
    removeItem: async (key: string) => void saved.delete(key),
  }
  const page = {
    now: () => Date.now(),
    seconds: { get: () => 0, subscribe: () => () => {} },
    chain: { l1Client: () => client },
    platform: { storage: { account } },
  } as unknown as ZkMoneyExitPage
  const records = getOldVersionWithdrawalStore(page.platform.storage.account)
  const moves = refundedMoves({
    moves: createMoveStore(openDatabase(memoryBackend())),
    page: { now: () => Date.now() },
  })
  /** What happened, in order, with the transactions sent by then. */
  const order: [string, number][] = []
  const claim = { phase: "done" as string, error: undefined as { code: string } | undefined }
  /** The refund the user could send themselves five minutes on, at each open and each wait. */
  const offered: (string[] | undefined)[] = []
  const offer = () => {
    const [record] = records.list()
    offered.push(record && oldVersionRefundOffer(record, Date.now() + 5 * 60_000)?.ids)
  }
  /** Ethereum runs every refund that was asked for and is still open. */
  const ethereumRuns = async () => {
    offer()
    for (const refund of records.list().flatMap((record) => record.refunds)) {
      if (refund.dropped) continue
      for (const id of refund.ids) {
        l1.ran.set(`0xran-${id}`, id)
        main.held.refunded.add(id)
        savings.held.refunded.add(id)
      }
    }
  }
  const exit = zkMoneyExit(moves, page, { wait: ethereumRuns }, (async () => {
    order.push(["claim", chain.sent.length])
    return claim
  }) as never)
  const ws = (portal: string, source: unknown, isSavings: boolean) =>
    ({
      source: { portal },
      savings: isSavings,
      open: async () => {
        offer()
        return { source }
      },
      registration: async () => ({ controller: { load: async () => {} } }),
    } as unknown as WithdrawableSource)
  const sources = { main: ws(MAIN, main.source, false), savings: ws(SAVINGS, savings.source, true) }
  return {
    chain,
    l1,
    storage,
    records,
    order,
    offered,
    claim,
    exit,
    held: main.held,
    ...sources,
    run: (list: WithdrawableSource[] = [sources.main]) =>
      exit.run(list, TO, (stage) => order.push([stage, chain.sent.length]), usd),
    /** What the screen quotes: each source's read, as Main's and Savings' amounts. */
    quote: async () =>
      exit.quote([
        { ws: sources.main, read: await main.source.runtime.candidates({ fresh: true }) },
        { ws: sources.savings, read: await savings.source.runtime.candidates({ fresh: true }) },
      ]),
    /** An earlier run's refund of Main's deposit, still open. */
    earlier: (refund: Partial<OldVersionRefund>) =>
      records.put({
        id: "earlier",
        startTime: NOW_MS,
        to: TO,
        fromBlock: "100",
        allSent: true,
        phase: "sending",
        refunds: [
          { portal: MAIN, ids: ["m0"], usd: String(30n * DAI), l2TxHash: "0xearlier", ...refund },
        ],
      }),
    /** The wallet runtime's check of `id`, with every refund's transaction mined on L2. */
    check: (id: string) => settleOldVersionWithdrawal(page, moves, id, async () => "included"),
    /** Moves Ethereum's clock and the rollup's on by `ms`, and the device's by `device`. */
    advance: (ms: number, device = ms) => {
      vi.setSystemTime(Date.now() + device)
      l1.now += ms / 1000
      chain.now += BigInt(ms / 1000)
    },
  }
}

const sentBy = (records: readonly OldVersionWithdrawal[], id: string) =>
  records.find((record) => record.id === id)?.refunds

beforeEach(() => void vi.useFakeTimers({ toFake: ["Date"], now: NOW_MS }))
afterEach(() => void vi.useRealTimers())

describe("withdrawing old versions' funds to Ethereum from zk.money", () => {
  it("claims the name, asks a relayer for each refund, and each one arrives whole", async () => {
    const f = await fixture({ savings: [deposit("s0", 5n * DAI)] })
    f.held.waiting = 4n * DAI

    const result = await f.run([f.savings, f.main])

    // Safe to close only once every refund is asked for.
    expect(f.order).toEqual([
      ["preparing", 0],
      ["claim", 0],
      ["sending", 2],
    ])
    expect(result).toEqual({ sent: 40n * DAI, left: 4n * DAI, hash: "0xran-s0" })
    // Process manually stays off Main's refund while the run still sends Savings'.
    expect(f.offered).toEqual([undefined, undefined, ["m0"]])
    // Main first, each refund in a transaction of its own, and no fee taken from either.
    expect(f.records.list()).toEqual([
      {
        id: expect.any(String),
        startTime: NOW_MS,
        to: TO,
        fromBlock: "100",
        allSent: true,
        phase: "done",
        refunds: [
          {
            portal: MAIN,
            ids: ["m0"],
            deposits: [{ leafIndex: "m0-leaf", amount: String(30n * DAI) }],
            usd: String(30n * DAI),
            l2TxHash: txHash(1),
            sentAt: NOW_MS,
            relay: { requestId: REQUEST_ID, deadline: DEADLINE, attempt: 0 },
            l1TxHash: "0xran-m0",
          },
          {
            portal: SAVINGS,
            ids: ["s0"],
            deposits: [{ leafIndex: "s0-leaf", amount: String(5n * DAI) }],
            usd: String(10n * DAI),
            l2TxHash: txHash(2),
            sentAt: NOW_MS,
            relay: { requestId: REQUEST_ID, deadline: DEADLINE, attempt: 0 },
            l1TxHash: "0xran-s0",
          },
        ],
      },
    ])
  })

  it("sends nothing when the name claim stops", async () => {
    const f = await fixture()
    f.claim.phase = "needsAttention"
    f.claim.error = { code: "migration.stepUnfinished" }

    await expect(f.run()).rejects.toMatchObject({
      code: "withdraw.oldVersionSetupFailed",
      detail: "migration.stepUnfinished",
    })
    expect(f.chain.sent).toEqual([])
    expect(f.records.list()).toEqual([])
  })

  it("has the old versions read again however it ends, but not when its name claim stops", async () => {
    const f = await fixture()
    const reads = oldVersionWithdrawals.get()
    f.claim.phase = "needsAttention"
    await expect(f.run()).rejects.toMatchObject({ code: "withdraw.oldVersionSetupFailed" })
    expect(oldVersionWithdrawals.get()).toBe(reads)

    f.claim.phase = "done"
    const offline = async () => Promise.reject(new Error("offline"))
    await expect(f.run([f.main, { ...f.savings, open: offline }])).rejects.toThrow("offline")
    expect(f.chain.sent).toHaveLength(1)
    expect(oldVersionWithdrawals.get()).toBe(reads + 1)

    await (await fixture()).run()
    expect(oldVersionWithdrawals.get()).toBe(reads + 2)
  })

  it("quotes what a run then moves: every refund whole, but none that is not worth a relay", async () => {
    const dust = MINIMUM_RELAYED_REFUND - 1n
    const f = await fixture({
      main: [deposit("m0", 30n * DAI), deposit("m1", dust)],
      savings: [deposit("s0", 5n * DAI)],
    })

    expect(await f.quote()).toEqual({ moving: { main: 30n * DAI, savings: 5n * DAI } })
    await expect(f.run([f.main, f.savings])).resolves.toMatchObject({ sent: 40n * DAI, left: dust })
  })

  it.each<[string, Partial<OldVersionRefund>, number, number]>([
    ["its relay request is live", asked(), EXPIRED_AFTER_MS - 2_000, EXPIRED_AFTER_MS - 2_000],
    ["only the device's clock passed its request's deadline", asked(), 0, EXPIRED_AFTER_MS],
    [
      "an older build broadcast it under two hours ago",
      BROADCAST,
      MIGRATION_RESEND_AFTER_MS - 1_000,
      MIGRATION_RESEND_AFTER_MS - 1_000,
    ],
    [
      "only the device's clock passed two hours since an older build broadcast it",
      BROADCAST,
      0,
      MIGRATION_RESEND_AFTER_MS,
    ],
  ])("never asks again for a refund while %s", async (_, refund, ethereum, device) => {
    const f = await fixture()
    await f.earlier(refund)
    f.advance(ethereum, device)

    expect(await f.quote()).toEqual({ moving: { main: 0n, savings: 0n } })
    await expect(f.run()).rejects.toMatchObject({ code: "withdraw.nothingToSend" })
    expect(f.chain.sent).toEqual([])
    expect(f.records.get("earlier")).toMatchObject({ phase: "sending" })
    expect(sentBy(f.records.list(), "earlier")![0]!.dropped).toBeUndefined()
  })

  it.each<[string, Partial<OldVersionRefund>, number, number]>([
    ["its relay request expired unrun: the next one offers more", asked(), EXPIRED_AFTER_MS, 1],
    ["its second relay request expired unrun too", asked(1), EXPIRED_AFTER_MS, 2],
    [
      "an older build broadcast it two hours ago, to a relayer that is gone",
      BROADCAST,
      MIGRATION_RESEND_AFTER_MS,
      0,
    ],
  ])("asks a relayer again for a refund once %s", async (_, refund, after, attempt) => {
    const f = await fixture()
    await f.earlier(refund)
    f.advance(after)

    expect(await f.quote()).toEqual({ moving: { main: 30n * DAI, savings: 0n } })
    await expect(f.run()).resolves.toMatchObject({ sent: 30n * DAI })

    expect(f.chain.sent).toHaveLength(1)
    // The earlier ask is over, and the one that replaced it ran.
    expect(f.records.get("earlier")).toMatchObject({
      phase: "failed",
      refunds: [{ ids: ["m0"], dropped: true }],
    })
    const [again] = f.records.list().filter((record) => record.id !== "earlier")
    expect(again).toMatchObject({
      phase: "done",
      refunds: [{ ids: ["m0"], l1TxHash: "0xran-m0", relay: { requestId: REQUEST_ID, attempt } }],
    })
  })

  it("takes the funds of a withdrawal the background check ended, with the next ask", async () => {
    const f = await fixture()
    await f.earlier(asked())
    f.advance(EXPIRED_AFTER_MS)
    expect(await f.check("earlier")).toMatchObject({
      phase: "failed",
      refunds: [{ ids: ["m0"], dropped: true }],
    })

    expect(await f.quote()).toEqual({ moving: { main: 30n * DAI, savings: 0n } })
    await expect(f.run()).resolves.toMatchObject({ sent: 30n * DAI })
    expect(f.records.list().filter((record) => record.id !== "earlier")).toMatchObject([
      { phase: "done", refunds: [{ ids: ["m0"], l1TxHash: "0xran-m0", relay: { attempt: 1 } }] },
    ])
  })

  it("keeps a refund that Ethereum ran before its request expired", async () => {
    const f = await fixture()
    await f.earlier(asked())
    f.l1.ran.set("0xran-m0", "m0")
    f.held.refunded.add("m0")
    f.advance(EXPIRED_AFTER_MS)

    await expect(f.run()).rejects.toMatchObject({ code: "withdraw.nothingToSend" })
    expect(f.chain.sent).toEqual([])
    expect(f.records.get("earlier")).toMatchObject({
      phase: "done",
      refunds: [{ l1TxHash: "0xran-m0" }],
    })
    expect(sentBy(f.records.list(), "earlier")![0]!.dropped).toBeUndefined()
  })

  it("quotes, claims, sends and saves nothing while this browser's records don't read", async () => {
    const f = await fixture()
    f.storage.unread = true

    await expect(f.quote()).rejects.toMatchObject({ code: "withdraw.recordsUnread" })
    await expect(f.run()).rejects.toMatchObject({ code: "withdraw.recordsUnread" })
    expect(f.order).toEqual([["preparing", 0]])
    expect(f.chain.sent).toEqual([])
  })
})
