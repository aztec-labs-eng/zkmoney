// @vitest-environment node
/**
 * A burn that sends L1 several messages, from its send to its last release. Each message takes the
 * same amount, so only its ID tells it from the others, and the burn is done once L1 released all.
 */
import { afterEach, describe, expect, it, vi } from "vitest"
import { TxStatus } from "@aztec-labs/stdlib/tx"
import { CLOCK_SKEW_MARGIN_MS, MAX_TX_LIFETIME_MS } from "@obsidion/core/constants"
import {
  L1WithdrawalFinalizationReader,
  type WithdrawalFinalizationReader,
  type WithdrawalIdentity,
} from "@obsidion/sdk"
import { encodeAbiParameters, type Hex } from "viem"
import { foundry } from "viem/chains"
import type { WithdrawalPhase } from "../../../src/core/services/bridge/types"
import { createOperations } from "../../../src/engine/operations/operations"
import { l1PublicClient } from "../../../src/engine/page/pageChain"
import { createProver } from "../../../src/engine/runtime/prover"
import { reorgPass } from "../../../src/engine/runtime/reorgPass"
import { openDatabase } from "../../../src/engine/store/database"
import { memoryBackend } from "../../../src/engine/store/memoryBackend"
import { memoryStore } from "../../../src/engine/store/store"
import { burnSeen } from "../../../src/engine/withdrawals/withdrawalMessageEvents"
import { withdrawalRecord } from "../../../src/engine/withdrawals/withdrawalRecord"
import { createWithdrawals } from "../../../src/engine/withdrawals/withdrawals"
import {
  trackWithdrawalSubmission,
  withdrawalStepper,
  type WithdrawalTrackerNode,
} from "../../../src/engine/withdrawals/withdrawalTracker"

const hash = (byte: string) => `0x${byte.repeat(32)}` as Hex
const [BURN, ID_1, ID_2, RELEASE_1, RELEASE_2] = ["11", "1d", "2d", "4e", "5e"].map(hash)
const RELEASES = new Map([
  [ID_1, RELEASE_1],
  [ID_2, RELEASE_2],
])
const AMOUNT = "4"
/** What a burn pays when that is not what its record was seeded with. */
const OTHER_AMOUNT = BigInt(AMOUNT) + 1n
const SENT_AT = 1_000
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

/** A burn of `ids` at `phase`, sent already unless it is `submitting`, over a chain a test moves. */
async function burnOf(ids: readonly Hex[], phase: WithdrawalPhase) {
  const backend = memoryBackend()
  const chain = {
    now: SENT_AT * 2,
    receipt: { status: TxStatus.PROVEN } as Receipt,
    /** The messages L1 reads spent. */
    spent: new Set<Hex>(),
    reader: {} as Partial<WithdrawalFinalizationReader>,
  }
  const node = { getTxReceipt: async () => chain.receipt }
  /** The wallet as it opens on what the backend holds. */
  const open = async () => {
    const now = () => chain.now
    const db = openDatabase(backend)
    const store = createWithdrawals({ db, now })
    const operations = createOperations({ db, now })
    await store.all()
    const pass = () => {
      const wiring = {
        db,
        node: node as unknown as WithdrawalTrackerNode,
        live: memoryStore<ReadonlySet<string>>(new Set()).readonly,
        deployment: DEPLOYMENT,
        withdrawalIds: async () => {
          throw new Error("the burn's effect is not indexed yet")
        },
        finalizationReader: {
          isSpent: async (id: Hex) => chain.spent.has(id),
          resolveL1TxHash: async (id: Hex) => RELEASES.get(id),
          ...chain.reader,
        },
      }
      return withdrawalStepper(store, wiring, now)()
    }
    const reorged = reorgPass({ withdrawalStorage: store, now })
    return {
      store,
      operations,
      pass,
      reorged: () => reorged({ node, networkId: NETWORK }),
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

afterEach(() => vi.unstubAllGlobals())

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
    chain.now = SENT_AT + MAX_TX_LIFETIME_MS + CLOCK_SKEW_MARGIN_MS + 1
    chain.receipt = DROPPED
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

  it("fails past its expiry once L1 answers that it released nothing", async () => {
    const { chain, pass, record } = await sentBurn(ids)
    chain.now = SENT_AT + MAX_TX_LIFETIME_MS + CLOCK_SKEW_MARGIN_MS + 1
    chain.receipt = DROPPED
    chain.reader.isSpent = async () => {
      throw new Error("rpc down")
    }
    await pass()
    expect(await record()).toMatchObject({ phase: "submitting" })

    chain.reader = {}
    await pass()
    expect(await record()).toMatchObject({
      phase: "failed",
      failure: { code: "withdrawal.dropped" },
    })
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

  it("is asked about in one request to L1", async () => {
    const { chain, pass, record } = await burnOf([ID_1, ID_2], "finalizing_l1")
    const requests: number[] = []
    const unspent = encodeAbiParameters([{ type: "bool" }], [false])
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      const calls = JSON.parse(init.body as string) as { id: number }[]
      requests.push(calls.length)
      return Response.json(calls.map(({ id }) => ({ jsonrpc: "2.0", id, result: unspent })))
    })
    const l1 = l1PublicClient({ l1Chain: foundry, l1RpcUrl: "http://l1.test" })
    const { portal } = DEPLOYMENT
    const reader = new L1WithdrawalFinalizationReader(l1, { portal })
    chain.reader = { isSpent: (id) => reader.isSpent(id) }
    await pass()
    expect(requests).toEqual([2])
    expect(await record()).toMatchObject({ phase: "finalizing_l1", unspentAt: chain.now })
  })

  it("is not demoted by a reorg after one release, and ends with the other", async () => {
    const { chain, pass, reorged, record } = await burnOf([ID_1, ID_2], "finalizing_l1")
    chain.spent.add(ID_1)
    await pass()
    const half = await record()

    chain.receipt = DROPPED
    await reorged()
    chain.now += MAX_TX_LIFETIME_MS
    await reorged()
    expect(await record()).toEqual(half)

    chain.spent.add(ID_2)
    await pass()
    expect(await record()).toMatchObject({ phase: "done" })
  })

  it("does not end while L1 shows no release for one it had read as released", async () => {
    const { chain, pass, record } = await burnOf([ID_1, ID_2], "finalizing_l1")
    chain.spent.add(ID_1)
    await pass()
    // An L1 reorg took the first release away as the second landed.
    chain.spent = new Set([ID_2])
    await pass()
    expect(await record()).toMatchObject({
      phase: "finalizing_l1",
      messages: [{ released: true }, { released: true }],
    })

    chain.spent.add(ID_1)
    await pass()
    expect(await record()).toMatchObject({ phase: "done" })
  })

  it("keeps the release another writer saved while an older read answers", async () => {
    const { chain, store, pass, record } = await burnOf([ID_1, ID_2], "finalizing_l1")
    const seen = burnSeen(await record())
    chain.reader.isSpent = async () => {
      await store.apply("w1", { type: "messageReleased", withdrawalId: ID_1, ...seen })
      return false
    }
    await pass()
    expect(await record()).toMatchObject({
      phase: "finalizing_l1",
      messages: [{ released: true }, { released: false }],
    })
  })

  it("keeps nothing of its releases where another writer settled it first", async () => {
    const { chain, store, pass, record } = await burnOf([ID_1, ID_2], "finalizing_l1")
    ;[ID_1, ID_2].forEach((id) => chain.spent.add(id))
    chain.reader.resolveL1TxHash = async (id) => {
      await store.apply("w1", { type: "patch", fields: { phase: "recovered" } })
      return RELEASES.get(id)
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
