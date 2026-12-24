import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  createMoveStore,
  memoryBackend,
  openDatabase,
  refundedMoves,
  type MoveRecord,
  type MoveStore,
  type OldVersionWithdrawal,
  type OldVersionWithdrawalStorage,
} from "@obsidion/front-core"
import { MIGRATION_RELAY_EXPIRY_MARGIN_MS } from "@obsidion/sdk"
import {
  getOldVersionWithdrawalStore,
  noteSelfRefunded,
  oldVersionRefundOffer,
  pendingRefundIds,
  setProducingOldVersionWithdrawal,
  settleOldVersionWithdrawal,
} from "@obsidion/wallet-features/flows/withdraw/oldVersionWithdrawals"
import { InMemoryStorageAdapter } from "../../../support/memoryStorage"
import { moveRecord } from "../../../support/moves"

/** The refund nullifier each L1 transaction ran. */
let ran = new Map<string, string>()
/** L1's clock, in seconds. */
let l1Now = 0
const l1 = {
  getBlockNumber: async () => 25_000n,
  getBlock: async () => ({ timestamp: BigInt(l1Now) }),
  getContractEvents: async ({ args }: { args: { nullifier: string[] } }) =>
    [...ran]
      .filter(([, id]) => args.nullifier.includes(id))
      .map(([transactionHash]) => ({ transactionHash })),
}
let page: Parameters<typeof settleOldVersionWithdrawal>[0]
let records: OldVersionWithdrawalStorage
/** Saves `next` as the record's latest copy, as a run sending it does. */
const save = (next: unknown) => records.put(next as OldVersionWithdrawal)

const TO = `0x${"f1".repeat(20)}`
const record = {
  id: "w1",
  startTime: 1,
  to: TO,
  feeUsd: String(2n * 10n ** 17n),
  fromBlock: "10",
  allSent: true,
  phase: "sending",
  refunds: [
    {
      portal: "0xold",
      ids: ["a"],
      deposits: [{ leafIndex: "7", amount: "1" }],
      usd: String(1965n * 10n ** 16n),
      l2TxHash: "0x01",
    },
    {
      portal: "0xold",
      ids: ["b", "c"],
      deposits: [{ leafIndex: "9", amount: "4" }],
      usd: String(965n * 10n ** 16n),
      l2TxHash: "0x02",
    },
  ],
}

let store: MoveStore
let MOVES: ReturnType<typeof refundedMoves>

/** An old version's move whose deposit is leaf `leaf` of `amount`. */
async function retired(id: string, leaf: bigint, amount: bigint) {
  const moved: MoveRecord = moveRecord({ id, deposit: { inboxIndex: leaf, amount, at: 1 } })
  await store.apply(id, { type: "migrated", record: moved, at: 2 })
}

beforeEach(async () => {
  const account = Object.assign(new InMemoryStorageAdapter(), {
    readOtherDatabases: async () => [],
  })
  page = { chain: { l1Client: () => l1 as never }, platform: { storage: { account } } }
  records = getOldVersionWithdrawalStore(account)
  await save(record)
  ran = new Map()
  store = createMoveStore(openDatabase(memoryBackend()))
  MOVES = refundedMoves({ moves: store, page: { now: () => 3 } })
})

describe("following a withdrawal of old-version funds", () => {
  it("stays pending until the portal ran every refund", async () => {
    await retired("returned", 7n, 1n)
    // Another rollup's Inbox can hold the same leaf index.
    await retired("other", 7n, 2n)
    ran.set("0xaaa", "a")
    expect(await settleOldVersionWithdrawal(page, MOVES, "w1")).toMatchObject({
      phase: "sending",
      refunds: [{ l1TxHash: "0xaaa" }, { ids: ["b", "c"] }],
    })
    // The move whose deposit the refund returned ends as recovered.
    expect(await store.get("returned")).toMatchObject({
      phase: "recovered",
      recoveredTo: TO,
      l1: { recoveryTx: "0xaaa" },
    })
    expect((await store.get("other"))?.phase).toBe("migrated")

    ran.set("0xbbb", "c")
    expect(await settleOldVersionWithdrawal(page, MOVES, "w1")).toMatchObject({
      phase: "done",
      refunds: [{ l1TxHash: "0xaaa" }, { l1TxHash: "0xbbb" }],
    })
  })

  it("saves a refund that ran on L1 while the moves cannot be read", async () => {
    // A store saved by a later build does not open.
    const unreadable = createMoveStore(
      openDatabase(memoryBackend(new Map([["acct/meta/moves", "9"]]))),
    )
    vi.spyOn(console, "warn").mockImplementation(() => {})
    ran.set("0xaaa", "a")
    const moves = refundedMoves({ moves: unreadable, page: { now: () => 3 } })
    expect(await settleOldVersionWithdrawal(page, moves, "w1")).toMatchObject({
      refunds: [{ l1TxHash: "0xaaa" }, { ids: ["b", "c"] }],
    })
  })

  it("ends a withdrawal whose broadcasts L2 dropped as failed, freeing its funds", async () => {
    const dropped = async () => "dropped" as const
    expect(await settleOldVersionWithdrawal(page, MOVES, "w1", dropped)).toMatchObject({
      phase: "failed",
      refunds: [{ dropped: true }, { dropped: true }],
    })
  })

  it("keeps a refund the run adds during a check, and stays pending until the run sent its last", async () => {
    ran.set("0xaaa", "a")
    ran.set("0xbbb", "b")
    await save({ ...record, allSent: false })
    const settling = settleOldVersionWithdrawal(page, MOVES, "w1")
    // The run sends a third refund while the check reads L1.
    const third = { portal: "0xold", ids: ["d"], usd: "1", l2TxHash: "0x03" }
    void save({ ...record, allSent: false, refunds: [...record.refunds, third] })
    expect(await settling).toMatchObject({
      phase: "sending",
      refunds: [{ l1TxHash: "0xaaa" }, { l1TxHash: "0xbbb" }, { ids: ["d"] }],
    })
  })
})

describe("ending a refund whose relay request expired unrun", () => {
  /** The requests' deadline on L1, in seconds, and the last second at which they count as live. */
  const DEADLINE = 1_800_000_000
  const LIVE_UNTIL = DEADLINE + MIGRATION_RELAY_EXPIRY_MARGIN_MS / 1000
  const relay = { requestId: `0x${"0b".repeat(32)}`, deadline: DEADLINE, attempt: 0 }
  const requested = { ...record, refunds: record.refunds.map((refund) => ({ ...refund, relay })) }
  /** Sets the device's clock and L1's, in seconds. */
  const at = (device: number, chain = device) => {
    vi.setSystemTime(device * 1000)
    l1Now = chain
  }
  /** The wallet runtime's check, with every refund's transaction mined on L2. */
  const check = () => settleOldVersionWithdrawal(page, MOVES, "w1", async () => "included")
  const dropped = (settled: OldVersionWithdrawal | null) =>
    settled?.refunds.map((refund) => refund.dropped)

  beforeEach(() => void vi.useFakeTimers({ toFake: ["Date"] }))
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it("ends a withdrawal none of whose requests ran as failed, freeing its funds", async () => {
    await save(requested)
    at(LIVE_UNTIL + 1)
    expect(await check()).toMatchObject({
      phase: "failed",
      refunds: [{ dropped: true }, { dropped: true }],
    })
    expect(pendingRefundIds(records.list())).toEqual(new Set())
  })

  it.each<[string, unknown, number, number]>([
    ["its request's margin has not passed", requested, LIVE_UNTIL, LIVE_UNTIL],
    ["only the device's clock passed its request", requested, LIVE_UNTIL + 3_600, LIVE_UNTIL],
    [
      "an older build broadcast it, with no request to expire",
      record,
      LIVE_UNTIL + 1,
      LIVE_UNTIL + 1,
    ],
  ])("leaves a refund pending while %s", async (_, saved, device, chain) => {
    await save(saved)
    at(device, chain)
    const settled = await check()
    expect(settled).toMatchObject({ phase: "sending" })
    expect(dropped(settled)).toEqual([undefined, undefined])
    expect(pendingRefundIds(records.list())).toEqual(new Set(["a", "b", "c"]))
  })

  it("keeps a refund that ran on L1 as run in the check that ends an expired one", async () => {
    await save(requested)
    ran.set("0xaaa", "a")
    at(LIVE_UNTIL + 1)
    const settled = await check()
    expect(settled).toMatchObject({
      phase: "done",
      refunds: [{ l1TxHash: "0xaaa" }, { dropped: true }],
    })
    expect(dropped(settled)).toEqual([undefined, true])
  })

  it("keeps a refund that landed on L1 before the check read L1's clock", async () => {
    await save(requested)
    at(LIVE_UNTIL + 1)
    // A check that read the logs before the clock would miss this refund and end it.
    vi.spyOn(l1, "getBlock").mockImplementation(async () => {
      ran.set("0xaaa", "a")
      return { timestamp: BigInt(l1Now) }
    })
    expect(await check()).toMatchObject({
      phase: "done",
      refunds: [{ l1TxHash: "0xaaa" }, { dropped: true }],
    })
  })
})

describe("processing an old-version withdrawal manually", () => {
  const WAIT = 5 * 60 * 1000
  const late = record.startTime + WAIT

  it("offers the first refund no relayer ran once a swap's wait passed since it was sent", () => {
    const sent = {
      ...record,
      refunds: [
        { ...record.refunds[0], sentAt: 100 },
        { ...record.refunds[1], sentAt: 100 + 3 * 60 * 1000 },
      ],
    }
    expect(oldVersionRefundOffer(sent as never, 100 + WAIT - 1)).toBeUndefined()
    expect(oldVersionRefundOffer(sent as never, 100 + WAIT)).toMatchObject({ l2TxHash: "0x01" })
    const ran = { ...sent, refunds: [{ ...sent.refunds[0], l1TxHash: "0xaaa" }, sent.refunds[1]] }
    expect(oldVersionRefundOffer(ran as never, 100 + WAIT)).toBeUndefined()
    expect(oldVersionRefundOffer(ran as never, sent.refunds[1].sentAt + WAIT)).toMatchObject({
      l2TxHash: "0x02",
    })
  })

  it("offers nothing on a withdrawal that ended, or whose refunds ran or were dropped", () => {
    expect(oldVersionRefundOffer({ ...record, phase: "done" } as never, late)).toBeUndefined()
    const refunds = [
      { ...record.refunds[0], l1TxHash: "0xaaa" },
      { ...record.refunds[1], dropped: true },
    ]
    expect(oldVersionRefundOffer({ ...record, refunds } as never, late)).toBeUndefined()
  })

  it("offers nothing while this tab's zk.money run is still sending it", () => {
    setProducingOldVersionWithdrawal("w1")
    expect(oldVersionRefundOffer(record as never, late)).toBeUndefined()
    setProducingOldVersionWithdrawal(undefined)
    expect(oldVersionRefundOffer(record as never, late)).toBeDefined()
  })

  it("ends the withdrawal once the user sent its last refund, even after L2 dropped its broadcast", async () => {
    await retired("returned", 9n, 4n)
    // The run that sent it stopped before it saved its last send.
    const { allSent: _, ...stopped } = record
    await save({
      ...stopped,
      refunds: [
        { ...record.refunds[0], l1TxHash: "0xaaa" },
        { ...record.refunds[1], dropped: true },
      ],
    })
    expect(
      await noteSelfRefunded(page, MOVES, "w1", record.refunds[1] as never, "0xself"),
    ).toMatchObject({
      phase: "done",
      allSent: true,
      refunds: [{ l1TxHash: "0xaaa" }, { l1TxHash: "0xself", dropped: undefined }],
    })
    expect(await store.get("returned")).toMatchObject({ phase: "recovered", recoveredTo: TO })
  })

  it("keeps a refund the user sent counted when a check that read L2 before it lands after", async () => {
    await save({
      ...record,
      refunds: [{ ...record.refunds[0], l1TxHash: "0xaaa" }, record.refunds[1]],
    })
    const dropped = async () => {
      // The user's refund is saved while the check waits on L2.
      await noteSelfRefunded(page, MOVES, "w1", record.refunds[1] as never, "0xself")
      return "dropped" as const
    }
    const settled = await settleOldVersionWithdrawal(page, MOVES, "w1", dropped)
    expect(settled).toMatchObject({ phase: "done", refunds: [{}, { l1TxHash: "0xself" }] })
    expect(settled!.refunds[1]!.dropped).toBeFalsy()
  })
})
