/** A move that waits on an L1 condition reads as delayed, never failed. */
import { describe, expect, it } from "vitest"
import { RELAYER_MAX_PENDING_AGE_MS, selectMoveState } from "../../src/engine/moveState"
import type { MoveRecord, MoveRecordQuote } from "../../src/engine/moveTransition"
import type { WithdrawalRecord } from "../../src/core/services/bridge/types"

const MINED = 10_000
const LIMITS = { maxDeposit: 1_000n, maxRedeem: 1_000n }

const move = (over: Partial<MoveRecord> = {}) => ({
  phase: "burned" as const,
  direction: "out" as const,
  amount: 102n,
  quote: { routed: 100n } as MoveRecordQuote,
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
    ["proven, the vault takes it", burn("finalizing_l1"), "pending"],
    ["released", burn("done"), "pending"],
    ["failed", burn("failed", { failure: { code: "withdrawal.dropped" } }), "failed"],
  ] as const)("reads the burn's %s withdrawal as %s", (_, withdrawal, kind) => {
    const observed = { at: MINED, ...LIMITS }
    expect(selectMoveState(move({ observed }), withdrawal, MINED).kind).toBe(kind)
  })

  it.each([
    ["out", { maxRedeem: 99n, maxDeposit: 1_000n }, "illiquidVault"],
    ["in", { maxRedeem: 1_000n, maxDeposit: 99n }, "vaultFull"],
  ] as const)(
    "delays a move %s past the terms' limit, until it reads again",
    (direction, terms, reason) => {
      const observed = { at: MINED, ...terms }
      expect(selectMoveState(move({ direction, observed }), burn("finalizing_l1"), MINED)).toEqual({
        kind: "delayed",
        reason,
        dropped: false,
      })
    },
  )

  it("marks the relayer's drop after its max pending age, and delays a move with no reason left", () => {
    const late = MINED + RELAYER_MAX_PENDING_AGE_MS
    const illiquid = { at: late, ...LIMITS, maxRedeem: 0n }
    expect(selectMoveState(move({ observed: illiquid }), burn("finalizing_l1"), late)).toEqual({
      kind: "delayed",
      reason: "illiquidVault",
      dropped: true,
    })
    expect(selectMoveState(move(), burn("finalizing_l1"), late)).toEqual({
      kind: "delayed",
      reason: "relayerDropped",
      dropped: true,
    })
  })

  it.each([
    ["burning", "proving"],
    ["burned", "pending"],
    ["released", "pending"],
    ["depositSeen", "pending"],
    ["claimed", "done"],
    ["failed", "failed"],
  ] as const)("reads a %s move with no burn record as %s", (phase, kind) => {
    expect(selectMoveState(move({ phase }), undefined, MINED).kind).toBe(kind)
  })

  it("reads a replayed burn's wait from its own start time, its amount for the quote", () => {
    const observed = { at: MINED, ...LIMITS, maxRedeem: 101n }
    const replayed = move({ startTime: MINED, quote: undefined, observed, replayedFrom: "0x0b" })
    expect(selectMoveState(move({ startTime: MINED, observed }), undefined, MINED).kind).toBe(
      "pending",
    )
    expect(selectMoveState(replayed, undefined, MINED)).toEqual({
      kind: "delayed",
      reason: "illiquidVault",
      dropped: false,
    })
    const late = MINED + RELAYER_MAX_PENDING_AGE_MS
    expect(
      selectMoveState(move({ startTime: MINED, replayedFrom: "0x0b" }), undefined, late),
    ).toEqual({
      kind: "delayed",
      reason: "relayerDropped",
      dropped: true,
    })
  })

  it("reads the move's own terminal phases over its burn", () => {
    expect(selectMoveState(move({ phase: "claimed" }), burn("done"), MINED).kind).toBe("done")
    expect(selectMoveState(move({ phase: "depositSeen" }), burn("done"), MINED).kind).toBe(
      "pending",
    )
    const failure = { code: "withdrawal.interrupted" } as const
    expect(selectMoveState(move({ phase: "failed", failure }), burn("submitting"), MINED)).toEqual({
      kind: "failed",
      failure,
    })
  })
})
