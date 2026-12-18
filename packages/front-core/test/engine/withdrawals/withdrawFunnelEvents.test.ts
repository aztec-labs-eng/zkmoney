import { describe, expect, it } from "vitest"
import type { ReportedPhases } from "../../../src/engine/withdrawals/withdrawFunnel"
import type { WithdrawalRecord } from "../../../src/core/services/bridge/types"
import { withdrawTransitions } from "../../../src/engine/withdrawals/withdrawFunnelEvents"

function record(over: Partial<WithdrawalRecord>): WithdrawalRecord {
  return {
    localId: "wdraw_a",
    recipient: "0x1111111111111111111111111111111111111111",
    recipientProvenance: "saved-recipient",
    amount: "10",
    tokenSymbol: "DAI",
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
      { event: "withdraw_finalization_ready", props: { since_confirm_ms: 60_000, asset: "main" } },
    ])
    const second = withdrawTransitions([record({})], first.next)
    expect(second.events).toEqual([])
  })

  it("reports finalized with the L1 wait and total, once", () => {
    const reported: ReportedPhases = { wdraw_a: "finalizing_l1" }
    const done = record({ phase: "done", endTime: 3_661_000 })
    const { events, next } = withdrawTransitions([done], reported)
    expect(events).toEqual([
      {
        event: "withdraw_finalized",
        props: { l1_wait_ms: 3_600_000, total_ms: 3_660_000, asset: "main" },
      },
    ])
    expect(withdrawTransitions([done], next).events).toEqual([])
  })

  it("reports a withdrawal paid out as unwrapped ether under the eth asset", () => {
    const unwrap = {
      executor: "0x00000000000000000000000000000000000000e7",
      nonce: "0x01",
    } as const
    const done = record({ phase: "done", endTime: 3_661_000, executorUnwrap: unwrap })
    const { events } = withdrawTransitions([done], {})
    expect(events.map((e) => [e.event, e.props.asset])).toEqual([
      ["withdraw_finalization_ready", "eth"],
      ["withdraw_finalized", "eth"],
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
      {
        event: "withdraw_finalization_ready",
        props: { since_confirm_ms: undefined, asset: "main" },
      },
      {
        event: "withdraw_finalized",
        props: { l1_wait_ms: undefined, total_ms: undefined, asset: "main" },
      },
    ])
  })
})
