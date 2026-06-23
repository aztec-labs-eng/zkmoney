import { createContext, useContext } from "react"

/** Lifecycle of a from-row paylink refund driven by `RefundFlowProvider`. */
export type RefundStep = "idle" | "refunding" | "success" | "error"

export interface RefundFlowValue {
  /** Current refund UI state. `idle` = nothing in flight. */
  step: RefundStep
  /** Live proving-stage label for the active refund (empty when none). */
  provingStage: string
  /** Seconds elapsed in the current proving stage. */
  provingElapsed: number
  /** Begin a refund for the paylink identified by its claim URL. */
  startRefund: (claimURL: string) => void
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
