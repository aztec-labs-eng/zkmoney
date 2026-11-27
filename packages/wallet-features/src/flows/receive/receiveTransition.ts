/**
 * Receive's screen state: the amount and note typed on the code, and the receipt of a payment. The
 * code itself is the visit's, which the screen reads beside this state.
 */
import type { ReceiveCode } from "@obsidion/front-core/headless"
import type { PaidCode } from "./watchRequestPayment"

export interface ReceiveScreenState {
  amount: string
  note: string
  /** What the code holds or was last asked to hold, as `codeFormKey`: a settled form mints once. */
  applied: string
  /** The code didn't take the form's last amount and note. */
  failed: boolean
  /** What paid the visit's code, while Receive shows the receipt. */
  payment?: PaidCode
}

export type ReceiveScreenEvent =
  | { type: "amount"; value: string }
  | { type: "note"; value: string }
  /** The visit shows a code: one from elsewhere (a fresh visit, the next one after a payment) resets the form. */
  | { type: "code"; code: ReceiveCode }
  /** The settled form is minted onto the code. */
  | { type: "submit"; key: string }
  | { type: "submitted" }
  /** The code didn't take it: the same form is minted again once it settles anew. */
  | { type: "submitFailed" }
  | { type: "paid"; payment: PaidCode }
  | { type: "receiptSeen" }

/** An amount and note as one key: a form and a code holding the same key need no mint. */
export const codeFormKey = (amount: number, note: string) => `${amount}|${note.trim()}`

export const RECEIVE_SCREEN: ReceiveScreenState = {
  amount: "",
  note: "",
  applied: codeFormKey(0, ""),
  failed: false,
}

export function receiveScreenTransition(
  s: ReceiveScreenState,
  e: ReceiveScreenEvent,
): ReceiveScreenState {
  switch (e.type) {
    case "amount":
      return { ...s, amount: e.value }
    case "note":
      return { ...s, note: e.value }
    case "code": {
      const key = codeFormKey(e.code.amount, e.code.note ?? "")
      if (key === s.applied) return s
      return {
        ...s,
        applied: key,
        amount: e.code.amount > 0 ? String(e.code.amount) : "",
        note: e.code.note ?? "",
      }
    }
    case "submit":
      return { ...s, applied: e.key }
    case "submitted":
      return { ...s, failed: false }
    case "submitFailed":
      return { ...s, applied: "", failed: true }
    case "paid":
      return { ...s, payment: e.payment }
    case "receiptSeen":
      return { amount: s.amount, note: s.note, applied: s.applied, failed: s.failed }
  }
}
