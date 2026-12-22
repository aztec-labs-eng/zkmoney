import type { TokenInTxService } from "../../types/tokens"
import type { Failure } from "../errors"

export type OperationState = "local" | "sent" | "settled" | "failed"

export type OperationFailureCause = "interrupted" | "dropped"

export interface SendPayload {
  networkId: string
  token: TokenInTxService
  amountAtomic: string
  to: string
  toTag?: string
  memo?: string
  requestId?: string
}

export interface PayoutPayload {
  networkId: string
  token: TokenInTxService
  amountAtomic: string
  flavor: "direct" | "email"
  linkId: string
  memo?: string
}

export type OperationKind =
  | { kind?: undefined; payload?: undefined }
  | { kind: "send"; payload: SendPayload }
  | { kind: "paylink-claim"; payload: PayoutPayload }
  | { kind: "paylink-refund"; payload: PayoutPayload }

export type Lifecycle =
  | "state"
  | "status"
  | "detailedStatus"
  | "progress"
  | "failure"
  | "error"
  | "cause"
  | "startedAt"
  | "endedAt"
  | "startTime"
  | "endTime"

export type DomainRecord<T extends { [K in keyof T]: K extends Lifecycle ? never : unknown }> = T

export type OperationRecord = OperationBase & OperationKind

export interface OperationBase {
  operationId: string
  flow: string
  summary: string
  parent?: string
  resumable?: boolean
  background?: boolean
  state: OperationState
  startedAt: number
  provingStartedAt?: number
  handedOffAt?: number
  txHash?: string
  failure?: Pick<Failure, "code">
  cause?: OperationFailureCause
  endedAt?: number
  readAt?: number
  dismissedAt?: number
  finalized?: boolean
}

export type OperationEvent =
  | { type: "proving"; at: number }
  | { type: "handedOff"; at: number }
  | { type: "resumed" }
  | { type: "described"; summary: string }
  | { type: "transfer"; transfer: Exclude<OperationKind, { kind?: undefined }> }
  | { type: "sent"; txHash: string }
  | { type: "settled"; at: number; txHash?: string }
  | { type: "demoted" }
  | { type: "finalized" }
  | { type: "noted"; memo: string }
  | {
      type: "failed"
      at: number
      failure?: Pick<Failure, "code">
      cause?: OperationFailureCause
      quiet?: boolean
    }
  | { type: "read"; at: number }
  | { type: "dismissed"; at: number }

const ended = (r: OperationRecord) => r.state === "settled" || r.state === "failed"

export function operationTransition(
  r: OperationRecord,
  e: OperationEvent,
): OperationRecord | undefined {
  switch (e.type) {
    case "proving":
      return r.state === "local" && r.provingStartedAt === undefined
        ? { ...r, provingStartedAt: e.at }
        : undefined
    case "handedOff":
      return r.state === "local" && r.handedOffAt === undefined
        ? { ...r, handedOffAt: e.at }
        : undefined
    case "resumed": {
      if (!r.resumable || r.endedAt !== undefined) return undefined
      const next: OperationRecord = { ...r, state: "local" }
      delete next.provingStartedAt
      delete next.handedOffAt
      delete next.txHash
      return next
    }
    case "described":
      return r.summary !== e.summary ? { ...r, summary: e.summary } : undefined
    case "transfer":
      return r.state === "local" ? { ...r, ...e.transfer } : undefined
    case "sent":
      return r.state === "local" ? { ...r, state: "sent", txHash: e.txHash } : undefined
    case "settled":
      return ended(r)
        ? undefined
        : { ...r, state: "settled", txHash: e.txHash ?? r.txHash, endedAt: e.at }
    case "demoted": {
      if (!ended(r) || !r.txHash || r.finalized) return undefined
      const next: OperationRecord = { ...r, state: "sent" }
      delete next.endedAt
      delete next.failure
      delete next.cause
      delete next.readAt
      delete next.dismissedAt
      return next
    }
    case "finalized":
      return ended(r) && !r.finalized ? { ...r, finalized: true } : undefined
    case "noted":
      return r.kind && !r.payload.memo
        ? ({ ...r, payload: { ...r.payload, memo: e.memo } } as OperationRecord)
        : undefined
    case "failed": {
      if (ended(r)) return undefined
      const { failure, cause, at: endedAt, quiet } = e
      const read = quiet ? endedAt : undefined
      return {
        ...r,
        failure,
        cause,
        state: "failed",
        endedAt,
        readAt: read,
        dismissedAt: read,
      }
    }
    case "read":
      return r.endedAt !== undefined && r.readAt === undefined ? { ...r, readAt: e.at } : undefined
    case "dismissed":
      return r.endedAt !== undefined && r.dismissedAt === undefined
        ? { ...r, readAt: r.readAt ?? e.at, dismissedAt: e.at }
        : undefined
  }
}
