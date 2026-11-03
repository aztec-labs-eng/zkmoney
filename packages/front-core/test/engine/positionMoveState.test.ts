/**
 * A position move that waits on an L1 condition reads as delayed or needs recovery, never failed
 * (R8). Each case covers its own branch of `selectPositionMoveState`.
 */
import { describe, expect, it } from "vitest"
import type { Address } from "viem"
import type { WithdrawalPhase } from "../../src/core/services/bridge/types"
import {
  selectPositionMoveState,
  type PositionMove,
  type PositionMoveObservations,
} from "../../src/engine/positionMoveState"

const ESCROW = `0x${"e5".repeat(20)}` as Address
const OWNER = `0x${"0a".repeat(20)}` as Address
const HOUR = 60 * 60 * 1000
const MAX_AGE = 14 * 24 * HOUR
const MINED = 1_000_000
const SHARES = 500n * 10n ** 18n

const out: PositionMove = { direction: "out", escrow: ESCROW }
const into: PositionMove = { direction: "in", escrow: ESCROW }

/** Released an hour after mining, the escrow funded and runnable, the vault liquid. */
const seen = (patch: Partial<PositionMoveObservations> = {}): PositionMoveObservations => ({
  now: MINED + HOUR,
  burn: { phase: "done", startTime: MINED - 60_000, minedAt: MINED },
  maxPendingAgeMs: MAX_AGE,
  escrow: { balance: SHARES, runSimulates: true },
  vault: { maxRedeem: SHARES, maxDeposit: SHARES },
  ...patch,
})
const phase = (p: WithdrawalPhase) => ({ burn: { phase: p, startTime: MINED, minedAt: MINED } })

describe("selectPositionMoveState", () => {
  it.each([
    ["the burn is proving", seen(phase("awaiting_proven"))],
    [
      "the escrow ran and the claim follows",
      seen({ escrow: { balance: 0n, runSimulates: false } }),
    ],
  ])("is pending while %s", (_, observed) => {
    expect(selectPositionMoveState(out, observed)).toEqual({ kind: "pending" })
  })

  it("is delayed while the vault cannot redeem, and resumes with liquidity unaided (AE2)", () => {
    const illiquid = seen({
      escrow: { balance: SHARES, runSimulates: false },
      vault: { maxRedeem: SHARES - 1n, maxDeposit: SHARES },
    })
    expect(selectPositionMoveState(out, illiquid)).toEqual({
      kind: "delayed",
      reason: "illiquidVault",
    })
    expect(selectPositionMoveState(out, seen())).toEqual({ kind: "pending" })
  })

  it("is delayed while the vault takes no more deposits", () => {
    const full = seen({ vault: { maxRedeem: SHARES, maxDeposit: 0n } })
    expect(selectPositionMoveState(into, full)).toEqual({ kind: "delayed", reason: "vaultFull" })
  })

  // The paused wrapper reverts the share transfer, so the shares never reach the escrow.
  it.each([
    ["the release of a move out", out, phase("finalizing_l1"), "release"],
    ["the escrow's run", into, {}, "escrowRun"],
  ] as const)("is delayed while a paused wrapper blocks %s", (_, move, patch, operation) => {
    const paused = seen({ ...patch, wrapperPaused: true, now: MINED + MAX_AGE })
    expect(selectPositionMoveState(move, paused)).toEqual({
      kind: "delayed",
      reason: "wrapperPaused",
      rebroadcast: operation,
    })
  })

  it.each([
    ["release", phase("finalizing_l1")],
    // A rebuilt burn has no `minedAt`; its `startTime` is its block's time.
    ["escrowRun", { burn: { phase: "done", startTime: MINED } }],
  ] as const)("flags the %s for re-broadcast past the relayer's max pending age", (op, patch) => {
    const young = seen({ ...patch, now: MINED + MAX_AGE - 1 })
    const old = seen({ ...patch, now: MINED + MAX_AGE })
    expect(selectPositionMoveState(into, young)).toEqual({ kind: "pending" })
    expect(selectPositionMoveState(into, old)).toEqual({
      kind: "delayed",
      reason: "relayerDropped",
      rebroadcast: op,
    })
  })

  it("needs recovery when the funded escrow's run reverts on no known condition", () => {
    const reverts = seen({ escrow: { balance: SHARES, runSimulates: false } })
    expect(selectPositionMoveState(out, reverts)).toEqual({
      kind: "needsRecovery",
      reason: "escrowReverts",
      fundsAt: ESCROW,
    })
  })

  it("is done once the destination claimed the deposit", () => {
    const claimed: PositionMove = {
      ...out,
      deposit: { inboxIndex: "7", amount: SHARES.toString(), claimed: true },
    }
    expect(selectPositionMoveState(claimed, seen({ escrow: undefined }))).toEqual({ kind: "done" })
  })

  it("ends recovered once the escrow's funds were sent out", () => {
    const recovered: PositionMove = { ...out, recovered: { to: OWNER, txHashes: [] } }
    expect(selectPositionMoveState(recovered, seen())).toEqual({ kind: "recovered", to: OWNER })
  })

  it("is failed for a burn that never landed", () => {
    expect(selectPositionMoveState(out, seen(phase("failed")))).toEqual({ kind: "failed" })
  })
})
