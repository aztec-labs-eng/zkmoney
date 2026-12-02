/** A split share's pay sheet: idle, paying through the send's stages, then done or failed. */
import type { PayStage } from "../contacts/contactPay"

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
