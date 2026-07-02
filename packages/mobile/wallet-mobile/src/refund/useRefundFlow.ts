import { createContext, useContext } from "react"

/**
 * Lifecycle of a from-row paylink refund driven by `RefundFlowProvider`.
 * `confirm` is the pre-prove confirmation sheet; only on `confirmRefund` does
 * the flow advance to `refunding` (the SDK dispatch). The modal dismisses back
 * to `idle` at the Mining handoff — the activity feed owns the rest.
 */
export type RefundStep = "idle" | "confirm" | "refunding"

export interface StartRefundOptions {
  onConfirmed?: () => void
}

export interface RefundFlowValue {
  /** Current refund UI state. `idle` = nothing in flight. */
  step: RefundStep
  /** Live proving-stage label for the active refund (empty when none). */
  provingStage: string
  /** Seconds elapsed in the current proving stage. */
  provingElapsed: number
  /** Amount to reclaim, shown on the confirm sheet (empty when idle). */
  refundAmount: string
  /**
   * Open the confirm sheet for the paylink at `claimURL`, stashing `amount`
   * for display. Does NOT dispatch — the refund only runs on `confirmRefund`.
   */
  startRefund: (claimURL: string, amount: string, options?: StartRefundOptions) => void
  /** Confirm the stashed refund → run the SDK dispatch + show progress. */
  confirmRefund: () => void
  /** Dismiss the confirm sheet without refunding. */
  cancelConfirm: () => void
  /** Request a pre-submit cancel of the in-flight refund. */
  requestCancel: () => void
}

export const RefundFlowContext = createContext<RefundFlowValue | null>(null)

/** Read the refund-flow state + actions. Throws outside `RefundFlowProvider`. */
export function useRefundFlow(): RefundFlowValue {
  const ctx = useContext(RefundFlowContext)
  if (ctx === null) {
    throw new Error("useRefundFlow must be used within a RefundFlowProvider")
  }
  return ctx
}
