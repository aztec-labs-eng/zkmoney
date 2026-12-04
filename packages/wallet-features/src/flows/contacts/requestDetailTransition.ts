/** The request detail sheet's state: the saved row it shows, and the cancel chain's step. */
import type { ErrorCode } from "@obsidion/core/errors"
import type { PaymentRequest } from "@obsidion/front-core/headless"

export type RequestDetailStep = "detail" | "confirm" | "cancelled"

export interface RequestDetailState {
  /** The request's saved row, once loaded. */
  row?: PaymentRequest
  /** Why the row could not be read: the sheet shows it in the row's place. */
  failure?: ErrorCode
  step: RequestDetailStep
  /** A cancel is on its way. */
  busy: boolean
}

export type RequestDetailEvent =
  | { type: "loaded"; row: PaymentRequest }
  | { type: "unread"; code: ErrorCode }
  | { type: "confirm" }
  | { type: "cancelling" }
  | { type: "cancelled" }
  /** The cancel lost the race to a terminal status: the sheet shows what the row became. */
  | { type: "lost"; row?: PaymentRequest }
  | { type: "failed" }

export function requestDetailTransition(
  s: RequestDetailState,
  e: RequestDetailEvent,
): RequestDetailState {
  switch (e.type) {
    case "loaded":
      return { ...s, row: e.row }
    case "unread":
      return { ...s, failure: e.code }
    case "confirm":
      return { ...s, step: "confirm" }
    case "cancelling":
      return { ...s, busy: true }
    case "cancelled":
      return { ...s, step: "cancelled", busy: false }
    case "lost":
      return { ...s, row: e.row ?? s.row, step: "detail", busy: false }
    case "failed":
      return { ...s, busy: false }
  }
}
