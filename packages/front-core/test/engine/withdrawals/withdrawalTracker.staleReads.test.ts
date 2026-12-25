// @vitest-environment node
/**
 * The tracker reads L2 and L1 while other writers move the same record. What it read of a burn that
 * moved meanwhile changes nothing, and what it read of a release is never lost.
 */
import { describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { TxStatus } from "@aztec-labs/stdlib/tx"
import { CLOCK_SKEW_MARGIN_MS, MAX_TX_LIFETIME_MS } from "@obsidion/core/constants"
import type { Hex } from "viem"
import type { WithdrawalFinalizationReader } from "@obsidion/sdk"
import type { WithdrawalPhase } from "../../../src/core/services/bridge/types"
import { withdrawalReleaseEta } from "../../../src/core/services/bridge/withdrawalReleaseEta"
import { SWEEP_PICKUP_SECONDS } from "../../../src/core/services/deposits/depositArrival"
import { openDatabase } from "../../../src/engine/store/database"
import { memoryBackend } from "../../../src/engine/store/memoryBackend"
import { memoryStore } from "../../../src/engine/store/store"
import { burnSeen, type BurnSeen } from "../../../src/engine/withdrawals/withdrawalMessageEvents"
import { withdrawalRecord } from "../../../src/engine/withdrawals/withdrawalRecord"
import { createWithdrawals } from "../../../src/engine/withdrawals/withdrawals"
import {
  revivePendingWithdrawal,
  withdrawalStepper,
  type TrackerWiring,
  type WithdrawalTrackerNode,
} from "../../../src/engine/withdrawals/withdrawalTracker"
import type { WithdrawalEvent } from "../../../src/engine/withdrawals/withdrawalTransition"

const hash = (byte: string) => `0x${byte.repeat(32)}` as Hex
const [BURN, ID, RELEASE] = ["11", "ab", "4e"].map(hash)
const RECIPIENT = "0x1234567890abcdef1234567890abcdef12345678"
/** Where the release's `Recovered` log says the payout's recovery account sent it. */
const RECOVERY = { recipient: "0x00000000000000000000000000000000000000ee", amount: 5n } as const
const SENT_AT = 1_000
/** Past the longest a tx lives, so a dropped answer is final. */
const DEAD_AT = SENT_AT + MAX_TX_LIFETIME_MS + CLOCK_SKEW_MARGIN_MS + 1
const DROPPED = { code: "withdrawal.dropped" } as const

type Reader = Partial<WithdrawalFinalizationReader>
type Receipt = { status: TxStatus; blockNumber?: number }

/** One burn at `phase`, and a tracker's pass over it with `reader` and what the node says of it. */
async function tracked(phase: WithdrawalPhase, reader: Reader = {}, status = TxStatus.PROVEN) {
  const backend = memoryBackend()
  const clock = { now: SENT_AT * 2 }
  const node = { getTxReceipt: async (): Promise<Receipt> => ({ status }) }
  /** The wallet as it opens on what the backend holds. */
  const open = async (reader: Reader) => {
    const now = () => clock.now
    const db = openDatabase(backend)
    const store = createWithdrawals({ db, now })
    await store.all()
    const pass = withdrawalStepper(
      store,
      {
        db,
        node: node as unknown as WithdrawalTrackerNode,
        live: memoryStore<ReadonlySet<string>>(new Set()).readonly,
        deployment: { portal: hash("aa"), l2Token: hash("0b") },
        withdrawalIds: (async () => [
          { withdrawalId: { toString: () => ID }, messageHash: Fr.ONE },
        ]) as unknown as TrackerWiring["withdrawalIds"],
        finalizationReader: {
          isSpent: async () => true,
          spentMany: async () => [],
          resolveL1TxHash: async () => RELEASE,
          ...reader,
        },
      },
      now,
    )
    return { store, pass, record: async () => (await store.get("w1"))! }
  }
  const opened = await open(reader)
  const seed = withdrawalRecord(
    {
      localId: "w1",
      networkId: "0xnet",
      phase,
      l2TxHash: BURN,
      recipient: RECIPIENT,
      recipientProvenance: "saved-recipient",
      amount: "1",
      tokenSymbol: "DAI",
      tokenDecimals: 18,
      startTime: SENT_AT,
      deployment: { portal: hash("aa"), l2Token: hash("0b"), executor: hash("5c") },
    },
    phase === "submitting" ? undefined : { withdrawalId: ID },
  )
  await opened.store.create(seed)
  return { ...opened, backend, clock, node, open }
}

describe("a tracker's pass", () => {
  it("writes no release on a burn a reorg took back while it read L1", async () => {
    const { store, pass, record } = await tracked("finalizing_l1", {
      isSpent: async () => {
        await store.apply("w1", { type: "demoted" })
        return true
      },
    })
    await pass()
    expect(await record()).toMatchObject({
      phase: "awaiting_proven",
      reorgEpoch: 1,
      messages: [{ withdrawalId: ID, released: false }],
    })
  })

  it("keeps a release it read when the rest of its reads fail, and no reorg takes it back", async () => {
    let down = true
    const { store, pass, record } = await tracked("finalizing_l1", {
      resolveL1TxHash: async () => {
        if (down) throw new Error("rpc down")
        return RELEASE
      },
    })
    await pass()
    expect(await store.apply("w1", { type: "demoted" })).toBeUndefined()

    down = false
    await pass()
    expect(await record()).toMatchObject({
      phase: "done",
      messages: [{ released: true, outcome: { l1TxHash: RELEASE } }],
    })
  })

  it("settles nothing on a release L1 took back before it was looked up, until L1 shows one", async () => {
    const l1 = { spent: true, release: undefined as Hex | undefined, down: true }
    const { store, pass, record } = await tracked("finalizing_l1", {
      isSpent: async () => l1.spent,
      resolveL1TxHash: async () => {
        if (l1.down) throw new Error("rpc down")
        return l1.release
      },
    })
    await pass()

    // An L1 reorg took the release away, so the lookup now answers that there is none.
    Object.assign(l1, { spent: false, down: false })
    await pass()
    const waiting = await record()
    expect(waiting).toMatchObject({ phase: "finalizing_l1", messages: [{ released: true }] })
    expect(waiting.unspentAt).toBeUndefined()
    expect(await store.apply("w1", { type: "demoted" })).toBeUndefined()

    Object.assign(l1, { spent: true, release: RELEASE })
    await pass()
    expect(await record()).toMatchObject({
      phase: "done",
      messages: [{ released: true, outcome: { l1TxHash: RELEASE } }],
    })
  })

  it("a recovery payout and its recovered phase survive the same commit", async () => {
    const { store, backend, pass, open } = await tracked("finalizing_l1", {
      recoveryIn: async () => RECOVERY,
    })
    // The wallet closes as soon as it shows the release's hash.
    store.list.subscribe(() => {
      const [shown] = store.list.get().records
      if (shown?.messages[0].outcome?.l1TxHash) backend.failing = { commits: true }
    })
    await pass()

    backend.failing = {}
    const reopened = await open({ resolveL1TxHash: async () => undefined })
    await reopened.pass()
    expect(await reopened.record()).toMatchObject({
      phase: "recovered",
      recoveryTxHash: RELEASE,
      recoveryTarget: RECOVERY.recipient,
      messages: [{ outcome: { l1TxHash: RELEASE, payout: RECOVERY.amount.toString() } }],
    })
  })

  it.each<[string, (seen: BurnSeen) => WithdrawalEvent[]]>([
    ["never saw mined", (seen) => [{ type: "submissionFailed", failure: DROPPED, ...seen }]],
    [
      "saw dropped after it was mined",
      () => [
        { type: "mined", l2TxHash: BURN, blockNumber: 1 },
        { type: "demoted" },
        { type: "demoted", droppedBurn: true },
      ],
    ],
  ])("times the release of a burn it %s from when it is mined again", async (_, failing) => {
    const releaseSeconds = 1_800
    const { store, pass, record, clock, node } = await tracked("submitting")
    for (const event of failing(burnSeen(await record()))) await store.apply("w1", event)
    expect((await record()).phase).toBe("failed")

    clock.now += 2 * (releaseSeconds + SWEEP_PICKUP_SECONDS) * 1_000
    await revivePendingWithdrawal(store, BURN)
    node.getTxReceipt = async () => {
      // The read of its proof, once it is mined.
      if ((await record()).phase === "l2_mined") throw new Error("rpc down")
      return { status: TxStatus.PROPOSED, blockNumber: 2 }
    }
    await pass()
    const mined = await record()
    expect(mined).toMatchObject({ phase: "l2_mined", phaseEnteredAt: clock.now })
    expect(withdrawalReleaseEta(mined, () => releaseSeconds, clock.now)).toEqual({
      seconds: releaseSeconds + SWEEP_PICKUP_SECONDS,
      remaining: true,
    })
  })

  it("fails a burn a node took back once its receipt still says dropped", async () => {
    const { store, pass, record, clock } = await tracked("submitting", {}, TxStatus.DROPPED)
    clock.now = DEAD_AT
    await pass()
    expect(await record()).toMatchObject({ phase: "failed" })
    await revivePendingWithdrawal(store, BURN)
    expect(await record()).toMatchObject({ phase: "submitting" })

    await pass()
    expect(await record()).toMatchObject({
      phase: "failed",
      failure: { code: "withdrawal.dropped" },
    })
  })
})
