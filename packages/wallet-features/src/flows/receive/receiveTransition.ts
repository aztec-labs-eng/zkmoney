/**
 * Receive's screen state: the amount and note typed on the code, a contact request's progress, and
 * the receipt of a payment. The code itself is the visit's, which the screen reads beside this state.
 */
import type { ErrorCode } from "@obsidion/core/errors"
import type { ReceiveCode } from "@obsidion/front-core/headless"
import { codeAmountInput } from "../../receive/receiveCode"
import type { PaidCode } from "./watchRequestPayment"

/** Why a contact request didn't go: its error's code, if it had one, and the values its words name. */
export interface RequestFailure {
  code?: ErrorCode
  data?: Readonly<Record<string, string>>
}

export interface ReceiveScreenState {
  amount: string
  note: string
  /** What the code holds or was last asked to hold, as `codeFormKey`: a settled form mints once. */
  applied: string
  /** The code didn't take the form's last amount and note. */
  failed: boolean
  /** What paid the visit's code, while Receive shows the receipt. */
  payment?: PaidCode
  /** The contact a request is on its way to. */
  sending?: string
  /** Why the last contact request didn't go. */
  requestFailure?: RequestFailure
  /** The contact the last request found still on a retired rollup: nothing was asked. */
  notUpgraded?: string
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
  /** A contact's request starts: it shows as sending while it waits for the wallet. */
  | { type: "requesting"; tag: string }
  | { type: "requestFailed"; failure: RequestFailure }
  | { type: "requestRefused"; tag: string }

/** An amount and note as one key: a form and a code holding the same key need no mint. */
export const codeFormKey = (amount: string, note: string) => `${amount}|${note.trim()}`

export const RECEIVE_SCREEN: ReceiveScreenState = {
  amount: "",
  note: "",
  applied: codeFormKey("", ""),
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
      const amount = codeAmountInput(e.code)
      const key = codeFormKey(amount, e.code.note ?? "")
      if (key === s.applied) return s
      return {
        ...s,
        applied: key,
        amount,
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
      return { ...s, payment: undefined }
    case "requesting":
      return { ...s, sending: e.tag, requestFailure: undefined, notUpgraded: undefined }
    case "requestFailed":
      return { ...s, sending: undefined, requestFailure: e.failure }
    case "requestRefused":
      return { ...s, sending: undefined, notUpgraded: e.tag }
  }
}
