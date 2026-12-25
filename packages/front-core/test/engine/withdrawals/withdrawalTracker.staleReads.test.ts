// @vitest-environment node
/**
 * The tracker reads L2 and L1 while other writers move the same record. What it read of a burn that
 * moved meanwhile changes nothing, and what it read of a release is never lost.
 */
import { describe, expect, it } from "vitest"
import { TxStatus } from "@aztec-labs/stdlib/tx"
import { CLOCK_SKEW_MARGIN_MS, MAX_TX_LIFETIME_MS } from "@obsidion/core/constants"
import type { Hex } from "viem"
import type { WithdrawalFinalizationReader } from "@obsidion/sdk"
import type { WithdrawalPhase } from "../../../src/core/services/bridge/types"
import { openDatabase } from "../../../src/engine/store/database"
import { memoryBackend } from "../../../src/engine/store/memoryBackend"
import { memoryStore } from "../../../src/engine/store/store"
import { withdrawalRecord } from "../../../src/engine/withdrawals/withdrawalRecord"
import { createWithdrawals } from "../../../src/engine/withdrawals/withdrawals"
import {
  revivePendingWithdrawal,
  withdrawalStepper,
  type WithdrawalTrackerNode,
} from "../../../src/engine/withdrawals/withdrawalTracker"

const hash = (byte: string) => `0x${byte.repeat(32)}` as Hex
const [BURN, ID, RELEASE] = ["11", "ab", "4e"].map(hash)
const SENT_AT = 1_000
/** Past the longest a tx lives, so a dropped answer is final. */
const DEAD_AT = SENT_AT + MAX_TX_LIFETIME_MS + CLOCK_SKEW_MARGIN_MS + 1

/** One burn at `phase`, and a tracker's pass over it with `reader` and what the node says of it. */
async function tracked(
  phase: WithdrawalPhase,
  reader: Partial<WithdrawalFinalizationReader> = {},
  status = TxStatus.PROVEN,
  now = SENT_AT * 2,
) {
  const store = createWithdrawals({ db: openDatabase(memoryBackend()), now: () => now })
  const seed = withdrawalRecord(
    {
      localId: "w1",
      networkId: "0xnet",
      phase,
      l2TxHash: BURN,
      recipient: "0x1234567890abcdef1234567890abcdef12345678",
      recipientProvenance: "saved-recipient",
      amount: "1",
      tokenSymbol: "DAI",
      tokenDecimals: 18,
      startTime: SENT_AT,
      deployment: { portal: hash("aa"), l2Token: hash("0b"), executor: hash("5c") },
    },
    phase === "submitting" ? undefined : { withdrawalId: ID },
  )
  await store.create(seed)
  const pass = withdrawalStepper(
    store,
    {
      node: { getTxReceipt: async () => ({ status }) } as unknown as WithdrawalTrackerNode,
      live: memoryStore<ReadonlySet<string>>(new Set()).readonly,
      deployment: { portal: hash("aa"), l2Token: hash("0b") },
      finalizationReader: {
        isSpent: async () => true,
        resolveL1TxHash: async () => RELEASE,
        ...reader,
      },
    },
    () => now,
  )
  return { store, pass, record: async () => (await store.get("w1"))! }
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

  it("fails a burn a node took back once its receipt still says dropped", async () => {
    const { store, pass, record } = await tracked("submitting", {}, TxStatus.DROPPED, DEAD_AT)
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
