/** A split share's pay sheet: idle, paying through the send's stages, then done or failed. */
import type { PayStage } from "../contacts/contactPay"
import type { Report } from "../requests/requestLandingTransition"

/** `failed` holds why the last pay didn't go through; Pay tries again. */
export type SharePay =
  | { phase: "idle" }
  | { phase: "paying"; stage?: PayStage }
  | { phase: "failed"; error: unknown }
  | { phase: "done" }

export type SharePayEvent =
  | { type: "pay" }
  | { type: "staged"; stage: PayStage }
  | { type: "paid" }
  /** The user stopped it before proving, or closed the passkey prompt: nothing was sent. */
  | { type: "cancelled" }
  | { type: "failed"; error: unknown }

export function sharePayTransition(s: SharePay, e: SharePayEvent): SharePay {
  switch (e.type) {
    case "pay":
      return s.phase === "idle" || s.phase === "failed" ? { phase: "paying" } : s
    case "staged":
      return s.phase === "paying" ? { phase: "paying", stage: e.stage } : s
    case "paid":
      return s.phase === "paying" ? { phase: "done" } : s
    case "cancelled":
      return s.phase === "paying" ? { phase: "idle" } : s
    case "failed":
      return s.phase === "paying" ? { phase: "failed", error: e.error } : s
  }
}

/**
 * Saying again that the payer paid another way, from the sheet's paid page: when they last said
 * it, and the try under way.
 */
export interface ShareRemind {
  at: number
  report: Report
}

export type ShareRemindEvent =
  | { type: "reminding" }
  | { type: "remindFailed"; error: unknown }
  | { type: "reminded"; at: number }

export function shareRemindTransition(s: ShareRemind, e: ShareRemindEvent): ShareRemind {
  switch (e.type) {
    case "reminding":
      return s.report.kind === "sending" ? s : { ...s, report: { kind: "sending" } }
    case "remindFailed":
      return s.report.kind === "sending" ? { ...s, report: { kind: "failed", error: e.error } } : s
    case "reminded":
      return s.report.kind === "sending" ? { at: e.at, report: { kind: "idle" } } : s
  }
}
