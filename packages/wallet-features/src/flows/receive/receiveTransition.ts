import type { ErrorCode } from "@obsidion/core/errors"
import type { ReceiveCode } from "@obsidion/front-core/headless"
import { codeAmountInput } from "../../receive/receiveCode"
import type { PaidCode } from "./watchRequestPayment"

export interface RequestFailure {
  code?: ErrorCode
  data?: Readonly<Record<string, string>>
}

export interface ReceiveScreenState {
  amount: string
  note: string
  applied: string
  failed: boolean
  payment?: PaidCode
  sending?: string
  requestFailure?: RequestFailure
  notUpgraded?: string
}

export type ReceiveScreenEvent =
  | { type: "amount"; value: string }
  | { type: "note"; value: string }
  | { type: "code"; code: ReceiveCode }
  | { type: "submit"; key: string }
  | { type: "submitted" }
  | { type: "submitFailed" }
  | { type: "paid"; payment: PaidCode }
  | { type: "receiptSeen" }
  | { type: "requesting"; tag: string }
  | { type: "requestFailed"; failure: RequestFailure }
  | { type: "requestRefused"; tag: string }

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
