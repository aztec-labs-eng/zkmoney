/** A position move that waits on an L1 condition reads as delayed, never failed. */
import { describe, expect, it } from "vitest"
import type { VaultMoveQuote } from "@obsidion/sdk"
import {
  RELAYER_MAX_PENDING_AGE_MS,
  selectPositionMoveState,
} from "../../src/engine/positionMoveState"
import type { PositionMoveRecord } from "../../src/engine/positionMoveTransition"
import type { WithdrawalRecord } from "../../src/core/services/bridge/types"

const MINED = 10_000
const LIMITS = { maxDeposit: 1_000n, maxRedeem: 1_000n }

const move = (over: Partial<PositionMoveRecord> = {}) => ({
  phase: "burned" as const,
  direction: "out" as const,
  quote: { routed: 100n } as VaultMoveQuote,
  ...over,
})
const burn = (phase: WithdrawalRecord["phase"], over: Partial<WithdrawalRecord> = {}) => ({
  phase,
  startTime: 0,
  minedAt: MINED,
  ...over,
})

describe("selectPositionMoveState", () => {
  it.each([
    ["proving", burn("submitting"), "proving"],
    ["submitting", burn("submitting", { l2TxHash: "0x01" }), "submitting"],
    ["mined", burn("l2_mined"), "pending"],
    ["proven, the vault takes it", burn("finalizing_l1"), "pending"],
    ["released", burn("done"), "pending"],
    ["failed", burn("failed", { failure: { code: "withdrawal.dropped" } }), "failed"],
  ] as const)("reads the burn's %s withdrawal as %s", (_, withdrawal, kind) => {
    const observed = { at: MINED, vault: LIMITS }
    expect(selectPositionMoveState(move({ observed }), withdrawal, MINED).kind).toBe(kind)
  })

  it.each([
    ["out", { maxRedeem: 99n, maxDeposit: 1_000n }, "illiquidVault"],
    ["in", { maxRedeem: 1_000n, maxDeposit: 99n }, "vaultFull"],
  ] as const)(
    "delays a move %s past the vault's limit, until it reads again",
    (direction, vault, reason) => {
      const observed = { at: MINED, vault }
      expect(
        selectPositionMoveState(move({ direction, observed }), burn("finalizing_l1"), MINED),
      ).toEqual({
        kind: "delayed",
        reason,
        dropped: false,
      })
    },
  )

  it("marks the relayer's drop after its max pending age, and delays a move with no reason left", () => {
    const late = MINED + RELAYER_MAX_PENDING_AGE_MS
    const illiquid = { at: late, vault: { ...LIMITS, maxRedeem: 0n } }
    expect(
      selectPositionMoveState(move({ observed: illiquid }), burn("finalizing_l1"), late),
    ).toEqual({
      kind: "delayed",
      reason: "illiquidVault",
      dropped: true,
    })
    expect(selectPositionMoveState(move(), burn("finalizing_l1"), late)).toEqual({
      kind: "delayed",
      reason: "relayerDropped",
      dropped: true,
    })
  })

  it("reads the move's own terminal phases over its burn", () => {
    expect(selectPositionMoveState(move({ phase: "claimed" }), burn("done"), MINED).kind).toBe(
      "done",
    )
    expect(selectPositionMoveState(move({ phase: "depositSeen" }), burn("done"), MINED).kind).toBe(
      "pending",
    )
    const failure = { code: "withdrawal.interrupted" } as const
    expect(
      selectPositionMoveState(move({ phase: "failed", failure }), burn("submitting"), MINED),
    ).toEqual({
      kind: "failed",
      failure,
    })
  })
})
