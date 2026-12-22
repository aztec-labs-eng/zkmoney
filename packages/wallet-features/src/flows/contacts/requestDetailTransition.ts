import type { ErrorCode } from "@obsidion/core/errors"
import type { PaymentRequest } from "@obsidion/front-core/headless"

export type RequestDetailStep = "detail" | "confirm"

export interface RequestDetailState {
  row?: PaymentRequest
  failure?: ErrorCode
  step: RequestDetailStep
  busy: boolean
}

export type RequestDetailEvent =
  | { type: "loaded"; row: PaymentRequest }
  | { type: "unread"; code: ErrorCode }
  | { type: "confirm" }
  | { type: "cancelling" }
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
    case "lost":
      return { ...s, row: e.row ?? s.row, step: "detail", busy: false }
    case "failed":
      return { ...s, busy: false }
  }
}
