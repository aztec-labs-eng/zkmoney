import { describe, expect, it } from "vitest"
import type { WithdrawalRecord } from "@obsidion/front-core"
import { withdrawTransitions, type ReportedPhases } from "../src/features/withdraw/withdrawFunnel"

function record(over: Partial<WithdrawalRecord>): WithdrawalRecord {
  return {
    localId: "wdraw_a",
    recipient: "0x1111111111111111111111111111111111111111",
    recipientProvenance: "saved-recipient",
    amount: "10",
    tokenSymbol: "BOLD",
    phase: "finalizing_l1",
    startTime: 1_000,
    phaseEnteredAt: 61_000,
    ...over,
  } as WithdrawalRecord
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
    const done = record({ phase: "done", endTime: 3_661_000 })
    const { events, next } = withdrawTransitions([done], reported)
    expect(events).toEqual([
      { event: "withdraw_finalized", props: { l1_wait_ms: 3_600_000, total_ms: 3_660_000 } },
    ])
    expect(withdrawTransitions([done], next).events).toEqual([])
  })

  it("a done record never seen entering the L1 leg reports both steps at once", () => {
    const done = record({ phase: "done", endTime: 3_661_000 })
    const { events } = withdrawTransitions([done], {})
    expect(events.map((e) => e.event)).toEqual([
      "withdraw_finalization_ready",
      "withdraw_finalized",
    ])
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
