/**
 * The pure read of an `EarnMove` at render: where the amount sits, whether the current phase has
 * run past its clock, which exits the row may offer and how long the phase should still take.
 * Nothing here is stored on the move, the mirror of `isWithdrawalDelayed` and `isStuckSweep`:
 * `earnSummary` and the rows call it with `now`, and the fast mock scales the clocks through
 * `thresholds` and `expectedMs`. Every clock runs from `phaseEnteredAt`.
 */

import { EARN_TERMINAL_PHASES } from "./types"
import type { EarnHealth, EarnMove, EarnMoveExit, EarnMovePhase } from "./types"
import { earnStepIndex } from "./earnSteps"

/** A pre-mine move older than this is reaped by its adapter, as `WITHDRAWAL_SUBMIT_TIMEOUT_MS`. */
export const EARN_SUBMIT_TIMEOUT_MS = 10 * 60 * 1000
/** Post-mine until the L1 release, `WITHDRAWAL_DELAYED_THRESHOLD_MS`: exits open at this age. */
export const EARN_RELEASE_DELAYED_MS = 60 * 60 * 1000
/** `released`/`sweeping` with no sweep seen, `STUCK_SWEEP_MS`. */
export const EARN_SWEEP_STUCK_MS = 4 * 60 * 1000
/** `pendingClaim` past the claim's usual minute. */
export const EARN_CREDIT_DELAYED_MS = 5 * 60 * 1000

/** Clock overrides, ms. Absent keys keep the constants above. */
export interface EarnMoveThresholds {
  release?: number
  sweep?: number
  credit?: number
}

/** Expected ms per non-terminal phase: the "usually about …" figures in the copy table. */
export const EARN_EXPECTED_PHASE_MS: Readonly<Partial<Record<EarnMovePhase, number>>> = {
  submitting: 60 * 1000,
  l2_mined: 40 * 60 * 1000,
  awaiting_proven: 40 * 60 * 1000,
  finalizing_l1: 15 * 60 * 1000,
  released: 60 * 1000,
  sweeping: 60 * 1000,
  pendingClaim: 60 * 1000,
}

export interface EarnMoveViewOptions {
  /** The wallet connected for L1 self-submits; `raw-susds` needs it to be the recipient. */
  connectedL1Address?: string
  thresholds?: EarnMoveThresholds
  /** Per-phase expected ms; the mock passes its timeline so the ETA follows its clock. */
  expectedMs?: Partial<Record<EarnMovePhase, number>>
}

/** Where the amount sits. Every pending row states this; the balance card sums it. */
export type EarnFundsLocation = "source" | "in-transit" | "destination"

export interface EarnMoveView {
  move: EarnMove
  fundsLocation: EarnFundsLocation
  /** Derived, non-terminal: past the clock for the current phase. */
  delayed: boolean
  exits: EarnMoveExit[]
  /** Index into `earnSteps(kind)`. */
  stepIndex: number
  /** Remaining expected time for this phase; undefined once delayed or terminal. */
  etaMs?: number
}

/**
 * `source` and `destination` are the two balances a move runs between. A recoverable or recovered
 * move is off the rail, neither on its way nor credited, so it counts as `source`: the row's note
 * says where the DAI actually is.
 */
export function fundsLocationFor(phase: EarnMovePhase): EarnFundsLocation {
  switch (phase) {
    case "submitting":
    case "failed":
    case "recoverable":
    case "recovered":
      return "source"
    case "claimed":
    case "paid":
      return "destination"
    default:
      return "in-transit"
  }
}

/** The clock a phase runs against; undefined where nothing is waited on (pre-mine, terminal). */
function thresholdFor(phase: EarnMovePhase, thresholds: EarnMoveThresholds): number | undefined {
  switch (phase) {
    case "l2_mined":
    case "awaiting_proven":
    case "finalizing_l1":
      return thresholds.release ?? EARN_RELEASE_DELAYED_MS
    case "released":
    case "sweeping":
      return thresholds.sweep ?? EARN_SWEEP_STUCK_MS
    case "pendingClaim":
      return thresholds.credit ?? EARN_CREDIT_DELAYED_MS
    default:
      return undefined
  }
}

/**
 * Derived, non-terminal `delayed`: a post-mine move that has sat in its phase past the clock. Not
 * a stored phase; presenters overlay "taking longer than usual" without firing a failure. Pre-mine,
 * recoverable and terminal moves are never delayed.
 */
export function isEarnMoveDelayed(
  move: EarnMove,
  now: number,
  thresholds: EarnMoveThresholds = {},
): boolean {
  const threshold = thresholdFor(move.phase, thresholds)
  if (threshold === undefined) return false
  return now - move.phaseEnteredAt >= threshold
}

function sameAddress(a: string | undefined, b: string | undefined): boolean {
  return !!a && !!b && a.toLowerCase() === b.toLowerCase()
}

/**
 * What the row may offer. A hash on the move means that exit is already in flight, so it is not
 * offered twice (`canSelfFinalizeWithdrawal`); `check-again` is always the first delayed exit. A
 * raw sUSDS settlement is accepted only from the payload's recipient, and an exit-l2 pays a SIPA
 * contract, which has no raw path.
 */
function exitsFor(
  move: EarnMove,
  delayed: boolean,
  health: EarnHealth,
  connectedL1Address: string | undefined,
): EarnMoveExit[] {
  const { phase, hashes } = move
  if (phase === "recoverable") return hashes.recovery ? [] : [{ kind: "recover" }]
  if (!delayed) return []
  const exits: EarnMoveExit[] = [{ kind: "check-again" }]
  if (phase === "finalizing_l1") {
    if (!hashes.finalize) exits.push({ kind: "finalize" })
    if (
      move.kind === "exit-l1" &&
      health.sky === "paused" &&
      sameAddress(connectedL1Address, move.recipient)
    ) {
      exits.push({ kind: "raw-susds" })
    }
  } else if (phase === "released" || phase === "sweeping") {
    if (!hashes.sweep) exits.push({ kind: "sweep" })
    if (!hashes.recovery) exits.push({ kind: "recover" })
  }
  return exits
}

/** Expected time left in the phase, floored at zero; undefined once delayed or with no clock. */
function etaFor(
  move: EarnMove,
  now: number,
  delayed: boolean,
  expectedMs: Partial<Record<EarnMovePhase, number>>,
): number | undefined {
  if (delayed || EARN_TERMINAL_PHASES.has(move.phase)) return undefined
  const expected = expectedMs[move.phase] ?? EARN_EXPECTED_PHASE_MS[move.phase]
  if (expected === undefined) return undefined
  return Math.max(0, expected - (now - move.phaseEnteredAt))
}

export function earnMoveView(
  move: EarnMove,
  now: number,
  health: EarnHealth,
  opts: EarnMoveViewOptions = {},
): EarnMoveView {
  const delayed = isEarnMoveDelayed(move, now, opts.thresholds)
  return {
    move,
    fundsLocation: fundsLocationFor(move.phase),
    delayed,
    exits: exitsFor(move, delayed, health, opts.connectedL1Address),
    stepIndex: earnStepIndex(move.kind, move.phase),
    etaMs: etaFor(move, now, delayed, opts.expectedMs ?? {}),
  }
}
