// @vitest-environment node
/**
 * A burn that sends L1 several messages, from its send to its last release. Each message takes the
 * same amount, so only its ID tells it from the others, and the burn is done once L1 released all.
 */
import { describe, expect, it } from "vitest"
import { TxStatus } from "@aztec-labs/stdlib/tx"
import { CLOCK_SKEW_MARGIN_MS, MAX_TX_LIFETIME_MS } from "@obsidion/core/constants"
import type { WithdrawalFinalizationReader, WithdrawalIdentity } from "@obsidion/sdk"
import type { Hex } from "viem"
import type { WithdrawalPhase } from "../../../src/core/services/bridge/types"
import { createOperations } from "../../../src/engine/operations/operations"
import { createPace } from "@obsidion/core/cadence"
import { createProver } from "../../../src/engine/runtime/prover"
import { startRuntime } from "../../../src/engine/runtime/runtime"
import { fixed } from "../../../src/engine/runtime/service"
import { openDatabase } from "../../../src/engine/store/database"
import { memoryBackend } from "../../../src/engine/store/memoryBackend"
import { memoryStore } from "../../../src/engine/store/store"
import { burnSeen } from "../../../src/engine/withdrawals/withdrawalMessageEvents"
import { withdrawalRecord } from "../../../src/engine/withdrawals/withdrawalRecord"
import { createWithdrawals } from "../../../src/engine/withdrawals/withdrawals"
import {
  trackWithdrawalSubmission,
  withdrawalStepper,
  withdrawalTracker,
  type TrackerRails,
  type WithdrawalTrackerNode,
} from "../../../src/engine/withdrawals/withdrawalTracker"

const hash = (byte: string) => `0x${byte.repeat(32)}` as Hex
const [BURN, ID_1, ID_2] = ["11", "1d", "2d"].map(hash)
const [RELEASE_1, RELEASE_2, LATER_RELEASE] = ["4e", "5e", "6e"].map(hash)
const RELEASES = new Map([
  [ID_1, RELEASE_1],
  [ID_2, RELEASE_2],
])
/** Where L1 logged the releases of `ids`, unless `txHash` made them all. */
const releasesOf = (ids: readonly Hex[], txHash?: Hex) =>
  ids.map((id) => ({ txHash: txHash ?? RELEASES.get(id)!, blockNumber: 1n, logIndex: 0 }))
const AMOUNT = "4"
/** What a burn pays when that is not what its record was seeded with. */
const OTHER_AMOUNT = BigInt(AMOUNT) + 1n
const SENT_AT = 1_000
/** Past the longest a tx lives, so a dropped answer is final. */
const DEAD_AT = SENT_AT + MAX_TX_LIFETIME_MS + CLOCK_SKEW_MARGIN_MS + 1
const NETWORK = "0xnet"
const DEPLOYMENT = { portal: `0x${"aa".repeat(20)}`, l2Token: hash("0b") } as const
const MINED = { status: TxStatus.CHECKPOINTED, blockNumber: 7 }
const DROPPED = { status: TxStatus.DROPPED }

/** What the sdk reports of a withdrawal it is about to send. */
const signed = (withdrawalId: Hex, amount = BigInt(AMOUNT)) => ({
  withdrawalId,
  amount,
  messageHash: hash(withdrawalId.slice(2, 4)),
  finalizationRequest: `0x${withdrawalId.slice(2, 4)}` as Hex,
})
const PAIR = [signed(ID_1), signed(ID_2)]

type Receipt = { status: TxStatus; blockNumber?: number }

const rpcDown = new Error("rpc down")

/** A burn of `ids` at `phase`, sent already unless it is `submitting`, over a chain a test moves. */
async function burnOf(ids: readonly Hex[], phase: WithdrawalPhase) {
  const backend = memoryBackend()
  const chain = {
    now: SENT_AT * 2,
    receipt: { status: TxStatus.PROVEN } as Receipt,
    /** The messages L1 released, and the ones it fails to answer for. */
    spent: new Set<Hex>(),
    unread: new Set<Hex>(),
    /** The releases the L1 block one read sees holds. */
    block: (): ReadonlySet<Hex> => chain.spent,
    /** Runs while a read of it is under way. */
    onRead: async () => {},
    reader: {} as Partial<WithdrawalFinalizationReader>,
  }
  const node = { getTxReceipt: async () => chain.receipt } as unknown as WithdrawalTrackerNode
  /** The wallet as it opens on what the backend holds. */
  const open = async () => {
    const now = () => chain.now
    const db = openDatabase(backend)
    const store = createWithdrawals({ db, now })
    const operations = createOperations({ db, now })
    await store.all()
    const rails = (): TrackerRails => {
      const { block, onRead, reader } = chain
      return {
        deployment: DEPLOYMENT,
        finalizationReader: {
          isSpent: async (id) => {
            const spent = block()
            await onRead()
            if (chain.unread.has(id)) throw rpcDown
            return spent.has(id)
          },
          spentMany: async (ids) => {
            const spent = block()
            await onRead()
            return ids.map((id) =>
              chain.unread.has(id)
                ? { status: "failure", error: rpcDown }
                : { status: "success", result: spent.has(id) },
            )
          },
          releasesOf: async (ids) => releasesOf(ids),
          ...reader,
        },
      }
    }
    const live = memoryStore<ReadonlySet<string>>(new Set()).readonly
    const withdrawalIds = async () => {
      throw new Error("the burn's effect is not indexed yet")
    }
    const pass = () =>
      withdrawalStepper(store, { ...rails(), db, node, live, withdrawalIds }, now)()
    /** Runs the tracker's own task, until the runtime it answers with stops. */
    const run = () => {
      const wallet = fixed("wallet", { node })
      const deps = { wallet, db, store, operations, rails: async () => rails(), now }
      return startRuntime([withdrawalTracker(deps)], {
        db,
        milestones: { after: async () => true, reached: () => true },
        visible: memoryStore(true).readonly,
        pace: createPace(),
        now,
        sinceLoad: now,
      })
    }
    return {
      store,
      operations,
      pass,
      run,
      submission: () =>
        trackWithdrawalSubmission(createProver({ now }).progress, store, "w1", "op", {
          db,
          operations,
        }),
      record: async () => (await store.get("w1"))!,
    }
  }
  const wallet = await open()
  const sent = phase !== "submitting"
  const total = `${BigInt(AMOUNT) * BigInt(ids.length)}`
  await wallet.store.create({
    ...withdrawalRecord({
      localId: "w1",
      networkId: NETWORK,
      operationId: "op",
      phase,
      ...(sent ? { l2TxHash: BURN, phaseEnteredAt: SENT_AT } : {}),
      recipient: "0x1234567890abcdef1234567890abcdef12345678",
      recipientProvenance: "saved-recipient",
      amount: total,
      rawAmount: total,
      tokenSymbol: "DAI",
      tokenDecimals: 0,
      startTime: SENT_AT,
      deployment: DEPLOYMENT,
    }),
    messages: ids.map((withdrawalId) => ({
      amount: AMOUNT,
      released: false,
      ...(sent ? { withdrawalId } : {}),
    })),
  })
  await wallet.operations.begin({ operationId: "op", flow: "withdraw", summary: "Withdrawal" })
  return { ...wallet, chain, open }
}

/** A burn of `ids` its flow stamped and lost sight of. */
async function sentBurn(ids: readonly Hex[]) {
  const burn = await burnOf(ids, "submitting")
  const submission = burn.submission()
  await submission.stamp(BURN, { withdrawals: ids.map((id) => signed(id)) })
  submission.stop()
  return burn
}

describe("the send of a burn", () => {
  // The amount of a burn's one message is its record's, until the burn is mined.
  it.each<[string, readonly Hex[], WithdrawalIdentity[]]>([
    ["its one message, whatever amount it reports", [ID_1], [signed(ID_1, OTHER_AMOUNT)]],
    ["each of its messages", [ID_1, ID_2], PAIR],
  ])("names %s, before the node takes it", async (_, ids, withdrawals) => {
    const { submission, record } = await burnOf(ids, "submitting")
    const tracked = submission()
    await tracked.stamp(BURN, { withdrawals })
    tracked.stop()
    const sent = await record()
    expect(sent).toMatchObject({ phase: "submitting", l2TxHash: BURN })
    expect(sent.messages).toEqual(
      withdrawals.map((withdrawal) => ({ ...withdrawal, amount: AMOUNT, released: false })),
    )
  })

  it.each<[string, readonly Hex[], WithdrawalIdentity[] | undefined]>([
    ["one withdrawal fewer", [ID_1, ID_2], [signed(ID_1)]],
    ["one withdrawal more", [ID_1], PAIR],
    ["another amount", [ID_1, ID_2], [signed(ID_1), signed(ID_2, OTHER_AMOUNT)]],
    ["withdrawals nobody named", [ID_1, ID_2], undefined],
  ])("is refused with %s, and nothing holds its hash", async (_, ids, withdrawals) => {
    const { submission, record, operations } = await burnOf(ids, "submitting")
    const before = await record()
    const tracked = submission()
    await expect(tracked.stamp(BURN, { withdrawals })).rejects.toMatchObject({ code: "invariant" })
    tracked.stop()
    expect(await record()).toEqual(before)
    expect(operations.view.get().records).toMatchObject([{ state: "local" }])
  })
})

describe.each([
  ["one message", [ID_1]],
  ["several messages", [ID_1, ID_2]],
])("a sent burn of %s its flow lost sight of", (_, ids) => {
  const last = ids[ids.length - 1]

  it("is mined by its receipt, and done once L1 released all of it", async () => {
    const { chain, pass, record } = await sentBurn(ids)
    chain.receipt = { status: TxStatus.PENDING }
    await pass()
    expect(await record()).toMatchObject({ phase: "submitting" })

    chain.receipt = MINED
    await pass()
    const { blockNumber } = MINED
    expect(await record()).toMatchObject({ phase: "awaiting_proven", blockNumber })

    chain.receipt = { ...MINED, status: TxStatus.PROVEN }
    ids.forEach((id) => chain.spent.add(id))
    await pass()
    expect(await record()).toMatchObject({ phase: "done" })
  })

  it("does not fail past its expiry while L1 shows a release, and ends once its receipt is in", async () => {
    const { chain, pass, record } = await sentBurn(ids)
    Object.assign(chain, { now: DEAD_AT, receipt: DROPPED })
    chain.spent.add(last)
    await pass()
    const waiting = await record()
    expect(waiting).toMatchObject({ phase: "submitting" })
    expect(waiting.failure).toBeUndefined()

    chain.receipt = { ...MINED, status: TxStatus.PROVEN }
    ids.forEach((id) => chain.spent.add(id))
    await pass()
    expect(await record()).toMatchObject({ phase: "done" })
  })

  it("does not fail on an older read of L1 once another saved its release", async () => {
    const { chain, store, pass, record } = await sentBurn(ids)
    Object.assign(chain, { now: DEAD_AT, receipt: DROPPED })
    const seen = burnSeen(await record())
    chain.onRead = async () => {
      await store.apply("w1", { type: "messageReleased", withdrawalId: last, ...seen })
    }
    await pass()
    const waiting = await record()
    expect(waiting).toMatchObject({ phase: "submitting" })
    expect(waiting.messages.at(-1)).toMatchObject({ withdrawalId: last, released: true })
    expect(waiting.failure ?? waiting.endTime).toBeUndefined()
  })

  it("fails past its expiry once L1 answers that it released none of it", async () => {
    const { chain, pass, record } = await sentBurn(ids)
    Object.assign(chain, { now: DEAD_AT, receipt: DROPPED })
    chain.unread.add(last)
    await pass()
    expect(await record()).toMatchObject({ phase: "submitting" })

    chain.unread.clear()
    await pass()
    expect(await record()).toMatchObject({
      phase: "failed",
      failure: { code: "withdrawal.dropped" },
    })
  })
})

describe.each([
  ["one message", [ID_1]],
  ["several messages", [ID_1, ID_2]],
])("a tracker's run over a burn of %s, stopped while it looks a release up", (_, ids) => {
  type Chain = Awaited<ReturnType<typeof burnOf>>["chain"]

  it.each<[string, WithdrawalPhase, (chain: Chain) => void]>([
    ["reads one of them unspent again", "finalizing_l1", (chain) => chain.spent.delete(ID_1)],
    [
      "settles it on another release",
      "done",
      (chain) => (chain.reader = { releasesOf: async (ids) => releasesOf(ids, LATER_RELEASE) }),
    ],
  ])("changes nothing once the next pass %s", async (_, phase, next) => {
    const { chain, run, pass, record } = await burnOf(ids, "finalizing_l1")
    ids.forEach((id) => chain.spent.add(id))
    let found!: () => void
    const lookup = new Promise<void>((resolve) => (found = resolve))
    const stopped = await new Promise<{ stop(): void }>((resolve) => {
      chain.reader.releasesOf = async (ids) => {
        resolve(runtime)
        await lookup
        return releasesOf(ids)
      }
      const runtime = run()
    })
    stopped.stop()

    chain.reader = {}
    next(chain)
    await pass()
    const kept = await record()
    expect(kept).toMatchObject({ phase })

    chain.now += 60_000
    found()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(await record()).toEqual(kept)
  })
})

describe("a burn of several messages waiting on L1", () => {
  it.each([
    ["in the order the burn made them", ID_1, ID_2],
    ["in reverse", ID_2, ID_1],
  ])("waits as one until the last is released, %s, across a restart", async (_, first, second) => {
    const { chain, pass, record, open } = await burnOf([ID_1, ID_2], "finalizing_l1")
    const released = async (read = record) =>
      (await read()).messages.filter((m) => m.released).map((m) => m.withdrawalId)

    chain.spent.add(first)
    await pass()
    expect(await record()).toMatchObject({ phase: "finalizing_l1", phaseEnteredAt: SENT_AT })
    expect(await released()).toEqual([first])

    chain.now += 60_000
    const later = await open()
    await later.pass()
    expect(await later.record()).toMatchObject({ phase: "finalizing_l1", phaseEnteredAt: SENT_AT })

    chain.spent.add(second)
    await later.pass()
    expect(await later.record()).toMatchObject({
      phase: "done",
      messages: [
        { withdrawalId: ID_1, released: true, outcome: { l1TxHash: RELEASE_1 } },
        { withdrawalId: ID_2, released: true, outcome: { l1TxHash: RELEASE_2 } },
      ],
    })
  })

  it("keeps each release as L1 shows it while no node has the burn's receipt", async () => {
    const { chain, pass, record } = await sentBurn([ID_1, ID_2])
    Object.assign(chain, { now: DEAD_AT, receipt: DROPPED })
    chain.spent.add(ID_1)
    await pass()
    chain.spent.add(ID_2)
    await pass()
    expect(await record()).toMatchObject({
      phase: "submitting",
      messages: [{ released: true }, { released: true }],
    })
  })

  it("ends only once one block of L1 shows all of it released", async () => {
    const { chain, pass, record } = await burnOf([ID_1, ID_2], "finalizing_l1")
    // An L1 reorg before each read: the two blocks hold one release each.
    const blocks = [ID_1, ID_2].map((id) => new Set([id]))
    chain.block = () => {
      blocks.reverse()
      return blocks[0]
    }
    await pass()
    await pass()
    expect(await record()).toMatchObject({
      phase: "finalizing_l1",
      messages: [{ released: true }, { released: true }],
    })

    chain.block = () => new Set([ID_1, ID_2])
    await pass()
    expect(await record()).toMatchObject({ phase: "done" })
  })

  it.each([
    ["dropped past its expiry", "submitting"],
    ["proven", "finalizing_l1"],
  ] as const)(
    "keeps the release it read of one while L1 fails to answer for the other, %s",
    async (_, phase) => {
      const ids = [ID_1, ID_2]
      const { chain, pass, open } = await (phase === "submitting"
        ? sentBurn(ids)
        : burnOf(ids, phase))
      Object.assign(chain, { now: DEAD_AT, receipt: DROPPED })
      chain.spent.add(ID_1)
      chain.unread.add(ID_2)
      await pass()

      const later = await open()
      const half = await later.record()
      expect(half).toMatchObject({ phase, messages: [{ released: true }, { released: false }] })
      expect(half.unspentAt).toBeUndefined()

      chain.receipt = { ...MINED, status: TxStatus.PROVEN }
      await later.pass()
      expect(await later.record()).toMatchObject({ phase: "finalizing_l1" })
      const dropped = { type: "demoted", droppedBurn: true } as const
      expect(await later.store.apply("w1", dropped)).toBeUndefined()

      chain.unread.clear()
      chain.spent.add(ID_2)
      await later.pass()
      expect(await later.record()).toMatchObject({ phase: "done" })
    },
  )

  it("keeps nothing of its releases where another writer settled it first", async () => {
    const { chain, store, pass, record } = await burnOf([ID_1, ID_2], "finalizing_l1")
    ;[ID_1, ID_2].forEach((id) => chain.spent.add(id))
    chain.reader.releasesOf = async (ids) => {
      await store.apply("w1", { type: "patch", fields: { phase: "recovered" } })
      return releasesOf(ids)
    }
    await pass()
    const settled = await record()
    expect(settled.phase).toBe("recovered")
    expect(settled.messages.map((m) => m.outcome)).toEqual([
      { kind: "unknown" },
      { kind: "unknown" },
    ])
  })
})
