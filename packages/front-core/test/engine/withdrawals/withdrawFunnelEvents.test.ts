import { describe, expect, it } from "vitest"
import type { ReportedPhases } from "../../../src/engine/withdrawals/withdrawFunnel"
import type { WithdrawalRecord } from "../../../src/core/services/bridge/types"
import {
  withdrawalRecord,
  type WithdrawalBurnFields,
} from "../../../src/engine/withdrawals/withdrawalRecord"
import { withdrawTransitions } from "../../../src/engine/withdrawals/withdrawFunnelEvents"

const ESCROW = "0x2222222222222222222222222222222222222222"

function record(over: Partial<WithdrawalBurnFields>): WithdrawalRecord {
  return withdrawalRecord({
    localId: "wdraw_a",
    recipient: "0x1111111111111111111111111111111111111111",
    recipientProvenance: "saved-recipient",
    amount: "10",
    tokenSymbol: "DAI",
    phase: "finalizing_l1",
    startTime: 1_000,
    phaseEnteredAt: 61_000,
    ...over,
  } as WithdrawalBurnFields)
}
describe("withdrawTransitions", () => {
  it("reports finalization-ready once, with the confirm→ready duration", () => {
    const first = withdrawTransitions([record({})], {})
    expect(first.events).toEqual([
      { event: "withdraw_finalization_ready", props: { since_confirm_ms: 60_000 } },
    ])
    const second = withdrawTransitions([record({})], first.next)
    expect(second.events).toEqual([])
  })

  it("reports finalized with the L1 wait and total, once", () => {
    const reported: ReportedPhases = { wdraw_a: "finalizing_l1" }
    const done = record({ phase: "done", unspentAt: 62_000, endTime: 3_661_000 })
    const { events, next } = withdrawTransitions([done], reported)
    expect(events).toEqual([
      { event: "withdraw_finalized", props: { l1_wait_ms: 3_600_000, total_ms: 3_660_000 } },
    ])
    expect(withdrawTransitions([done], next).events).toEqual([])
    // Its release read later, as a recovery.
    expect(withdrawTransitions([{ ...done, phase: "recovered" }], next).events).toEqual([])
  })

  it.each<[string, Partial<WithdrawalBurnFields>]>([
    ["came before the wait by L1's clock", { unspentAt: 62_000, endTime: 60_000 }],
    ["came before the wallet saw the wait", { endTime: 3_661_000 }],
    [
      "only funded the escrow whose leg ended the withdrawal",
      { unspentAt: 62_000, endTime: 3_661_000, swapEscrow: ESCROW, swapOutput: "USDC" },
    ],
  ])("reports no L1 wait where the release %s", (_, fields) => {
    const done = record({ phase: "done", ...fields })
    const { events } = withdrawTransitions([done], { wdraw_a: "finalizing_l1" })
    expect(events).toEqual([
      {
        event: "withdraw_finalized",
        props: { l1_wait_ms: undefined, total_ms: done.endTime! - done.startTime },
      },
    ])
  })

  it("a swap record counts as finalized at its release, and not again when the swap lands", () => {
    const released = record({ phase: "swapping", swapOutput: "USDC" })
    const { events, next } = withdrawTransitions([released], { wdraw_a: "finalizing_l1" })
    expect(events.map((e) => e.event)).toEqual(["withdraw_finalized"])
    const done = record({ phase: "done", swapOutput: "USDC", endTime: 3_661_000 })
    expect(withdrawTransitions([done], next).events).toEqual([])
  })

  it("prunes ids no longer in the store and keeps marks through a reorg demote", () => {
    const reported: ReportedPhases = { wdraw_gone: "done", wdraw_a: "finalizing_l1" }
    const demoted = record({ phase: "awaiting_proven" })
    const { events, next } = withdrawTransitions([demoted], reported)
    expect(events).toEqual([])
    expect(next).toEqual({ wdraw_a: "finalizing_l1" })
    // Re-entry after the demote does not re-report.
    expect(withdrawTransitions([record({})], next).events).toEqual([])
  })

  it("reports only the user's own cash-outs, and a split withdrawal once, by its funds leg", () => {
    const done = { phase: "done" as const, endTime: 3_661_000 }
    const records = [
      record({ ...done, localId: "sky", skyMove: {} as WithdrawalRecord["skyMove"] }),
      record({ ...done, localId: "vault", vaultMove: { holdingId: "fea-vault", nonce: "0x01" } }),
      record({ ...done, localId: "link", source: "paylink" }),
      record({ ...done, localId: "reg", intent: "registration" }),
      record({ ...done, localId: "mig", intent: "migration" }),
      record({ ...done, localId: "gas", groupId: "0x01", groupLeg: "gas" }),
      record({ ...done, localId: "funds", groupId: "0x01", groupLeg: "funds" }),
    ]
    const { events, next } = withdrawTransitions(records, {})
    expect(events.map((e) => e.event)).toEqual([
      "withdraw_finalization_ready",
      "withdraw_finalized",
    ])
    expect(next).toEqual({ funds: "done" })
  })

  it("omits durations it cannot compute rather than guessing", () => {
    const { events } = withdrawTransitions(
      [record({ phase: "done", phaseEnteredAt: undefined, endTime: undefined })],
      {},
    )
    expect(events).toEqual([
      { event: "withdraw_finalization_ready", props: { since_confirm_ms: undefined } },
      { event: "withdraw_finalized", props: { l1_wait_ms: undefined, total_ms: undefined } },
    ])
  })
})
