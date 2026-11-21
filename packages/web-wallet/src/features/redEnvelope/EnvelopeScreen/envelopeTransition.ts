/** The envelope screen's state machine: pure, so its tests drive it with events. */
import type { ErrorCode } from "@obsidion/front-core"

/** The envelope screen's own state; the envelope's comes from its Query. */
export interface EnvelopeFlowState {
  /**
   * `idle`: the screen shows the chain's state. `claiming`: the Open tap's claim proves and sends. `waiting`: the
   * claim is on chain and its share not read yet. `revealing`: the share was read while this screen watched, and the
   * envelope bursts open. `revealed`: the reveal ended, or the share was read before the screen showed.
   */
  phase: "idle" | "claiming" | "waiting" | "revealing" | "revealed"
  /** The claim's tx is sent. */
  sent: boolean
  /** Why the last claim failed. */
  error?: ErrorCode
  /** This wallet's share, once read. */
  share?: { amount: bigint; best: boolean }
  /** The unclaimed rest is on its way back. */
  refunding: boolean
  refundError?: ErrorCode
}

export type EnvelopeEvent =
  | { type: "claim" }
  | { type: "claimSent" }
  | { type: "claimFailed"; code: ErrorCode }
  | { type: "cancelled" }
  /** The chain shows this wallet's claim waiting. */
  | { type: "pending" }
  /** The chain shows this wallet's share. */
  | { type: "opened"; amount: bigint; best: boolean }
  /** The reveal's animation ended. */
  | { type: "revealed" }
  | { type: "refund" }
  | { type: "refundFailed"; code: ErrorCode }
  | { type: "refunded" }

export const INITIAL_ENVELOPE: EnvelopeFlowState = { phase: "idle", sent: false, refunding: false }

export function envelopeTransition(s: EnvelopeFlowState, e: EnvelopeEvent): EnvelopeFlowState {
  switch (e.type) {
    case "claim":
      return s.phase === "idle" && !s.share
        ? { ...s, phase: "claiming", sent: false, error: undefined }
        : s
    case "claimSent":
      return s.phase === "claiming" ? { ...s, sent: true } : s
    case "claimFailed":
      return s.phase === "claiming" ? { ...s, phase: "idle", sent: false, error: e.code } : s
    case "cancelled":
      return s.phase === "claiming" ? { ...s, phase: "idle", sent: false } : s
    case "pending":
      return s.phase === "idle" || s.phase === "claiming"
        ? { ...s, phase: "waiting", sent: true, error: undefined }
        : s
    case "opened":
      if (s.share) return s
      // Watched from the tap or the wait, it bursts open; read on arrival, it shows open at once.
      return {
        ...s,
        phase: s.phase === "claiming" || s.phase === "waiting" ? "revealing" : "revealed",
        share: { amount: e.amount, best: e.best },
        error: undefined,
      }
    case "revealed":
      return s.phase === "revealing" ? { ...s, phase: "revealed" } : s
    case "refund":
      return s.refunding ? s : { ...s, refunding: true, refundError: undefined }
    case "refundFailed":
      return { ...s, refunding: false, refundError: e.code }
    case "refunded":
      return { ...s, refunding: false }
  }
}
