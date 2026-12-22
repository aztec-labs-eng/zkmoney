// @vitest-environment node
import { describe, expect, it } from "vitest"
import type { WithdrawalRecord } from "../../../src/core/services/bridge/types"
import { WITHDRAWAL_DELAYED_THRESHOLD_MS } from "../../../src/core/services/bridge/withdrawalPhases"
import { RELAYER_MAX_PENDING_AGE_MS, selectMoveState } from "../../../src/engine/moves/moveState"

const MINED = 10_000
const LATE = MINED + RELAYER_MAX_PENDING_AGE_MS

type Move = Parameters<typeof selectMoveState>[0]
const move = (over: Partial<Move> = {}): Move => ({
  phase: "burned",
  startTime: 0,
  ...over,
})
const burn = (phase: WithdrawalRecord["phase"], over: Partial<WithdrawalRecord> = {}) => ({
  phase,
  startTime: 0,
  minedAt: MINED,
  ...over,
})

describe("selectMoveState", () => {
  it.each([
    ["proving", burn("submitting"), "proving"],
    ["submitting", burn("submitting", { l2TxHash: "0x01" }), "submitting"],
    ["mined", burn("l2_mined"), "pending"],
    ["released", burn("done"), "pending"],
  ] as const)("reads the burn's %s withdrawal as %s", (_, withdrawal, kind) => {
    expect(selectMoveState(move(), withdrawal, LATE).kind).toBe(kind)
  })

  it("reads a failed burn's failure, not the move's", () => {
    const failure = { code: "withdrawal.dropped" } as const
    expect(selectMoveState(move(), burn("failed", { failure }), MINED)).toEqual({
      kind: "failed",
      failure,
    })
  })

  const LATE_RELEASE = { kind: "delayed", reason: "releaseLate" }
  const RELAYER_DROPPED = { kind: "delayed", reason: "relayerDropped" }

  it("marks the relayer's drop at its max pending age", () => {
    const proven = burn("finalizing_l1")
    expect(selectMoveState(move(), proven, LATE - 1)).toEqual(LATE_RELEASE)
    expect(selectMoveState(move(), proven, LATE)).toEqual(RELAYER_DROPPED)
  })

  it("counts the drop from the burn's start when it was never seen mined", () => {
    const unseen = burn("finalizing_l1", { minedAt: undefined, startTime: MINED + 1 })
    expect(selectMoveState(move(), unseen, LATE)).toEqual(LATE_RELEASE)
    expect(selectMoveState(move(), unseen, LATE + 1)).toEqual(RELAYER_DROPPED)
  })

  it.each([
    ["burning", "proving"],
    ["burned", "pending"],
    ["released", "pending"],
    ["migrated", "done"],
    ["recovered", "recovered"],
    ["dropped", "dropped"],
  ] as const)("reads a %s move with no burn record as %s", (phase, kind) => {
    expect(selectMoveState(move({ phase }), undefined, LATE).kind).toBe(kind)
  })

  it("marks a release late a withdrawal's wait after its proof", () => {
    const proven = burn("finalizing_l1", { phaseEnteredAt: MINED * 2 })
    const at = MINED * 2 + WITHDRAWAL_DELAYED_THRESHOLD_MS
    expect(selectMoveState(move(), proven, at - 1).kind).toBe("pending")
    expect(selectMoveState(move(), proven, at)).toEqual(LATE_RELEASE)
    // Unproven, it waits on the proof.
    expect(selectMoveState(move(), burn("l2_mined"), at).kind).toBe("pending")
  })

  it("counts a replayed move's waits from its own start time", () => {
    const replayed = move({ startTime: MINED, replayedFrom: "0x0b" })
    const late = MINED + WITHDRAWAL_DELAYED_THRESHOLD_MS
    expect(selectMoveState(replayed, undefined, late - 1).kind).toBe("pending")
    expect(selectMoveState(replayed, undefined, late)).toEqual(LATE_RELEASE)
    expect(selectMoveState(replayed, undefined, LATE)).toEqual(RELAYER_DROPPED)
  })

  it("reads the move's own phases over its burn", () => {
    expect(selectMoveState(move({ phase: "claimed" }), burn("done"), MINED).kind).toBe("done")
    const proven = burn("finalizing_l1")
    expect(selectMoveState(move({ phase: "depositSeen" }), proven, LATE).kind).toBe("pending")
    const failure = { code: "withdrawal.interrupted" } as const
    expect(selectMoveState(move({ phase: "failed", failure }), burn("submitting"), MINED)).toEqual({
      kind: "failed",
      failure,
    })
  })
})
