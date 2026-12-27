import type { Failure } from "@obsidion/front-core/headless"

export type CardPanel =
  | "overview"
  | "application"
  | "fund"
  | "withdraw"
  | "independent"
  | "controls"
  | "dispute"
  | "recovery"
  | "migration"
export type CardFlowState = {
  panel: CardPanel
  phase: "idle" | "submitting" | "pending" | "unknown" | "completed" | "refused"
  requestRef?: string
  operation?: string
  failure?: Failure
}
export type CardFlowEvent =
  | { type: "open"; panel: CardPanel }
  | { type: "submit"; requestRef: string }
  | { type: "restore"; requestRef: string; operation?: string }
  | { type: "accepted"; requestRef: string; operation: string }
  | {
      type: "outcome"
      requestRef: string
      phase: "unknown" | "completed" | "refused"
      failure?: Failure
    }

/** Request identity guards every async result. Navigation preserves unresolved work. */
export function cardFlowTransition(current: CardFlowState, event: CardFlowEvent): CardFlowState {
  if (event.type === "open") {
    return ["idle", "completed", "refused"].includes(current.phase)
      ? { panel: event.panel, phase: "idle" }
      : { ...current, panel: event.panel }
  }
  if (event.type === "restore")
    return current.phase === "idle"
      ? {
          ...current,
          requestRef: event.requestRef,
          operation: event.operation,
          phase: event.operation ? "pending" : "unknown",
        }
      : current
  if (event.type === "submit")
    return current.phase === "idle"
      ? { ...current, phase: "submitting", requestRef: event.requestRef }
      : current
  if (
    current.requestRef !== event.requestRef ||
    current.phase === "completed" ||
    current.phase === "refused"
  )
    return current
  if (event.type === "accepted")
    return { ...current, phase: "pending", operation: event.operation, failure: undefined }
  return { ...current, phase: event.phase, failure: event.failure }
}
