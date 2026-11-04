import type { Failure } from "./errors"

/**
 * `local`: proving or submitting in this tab, which closing loses. `sent`: the hash is on the flow's
 * own record, so the chain decides from here and the tab may close. Only a page that is still
 * running an operation can advance it past `local`, so a `local` record from a page that no longer
 * runs the wallet was interrupted.
 */
export type OperationState = "local" | "sent" | "settled" | "failed"

/**
 * Why a record failed with no error of the flow's: `interrupted` ended before it was sent,
 * `dropped` was sent and the network turned it down.
 */
export type OperationFailureCause = "interrupted" | "dropped"

/**
 * The fields only an operation holds. A domain record that names its operation by `operationId`
 * declares none of them: see {@link DomainRecord}.
 */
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

/** A record type that keeps its domain facts and leaves the lifecycle to its operation. */
export type DomainRecord<T extends { [K in keyof T]: K extends Lifecycle ? never : unknown }> = T

/**
 * The one record of a user-started transaction, from its first proof to its fate on chain. Every
 * surface that says whether the tab may close (the flow's modal, the bell, the leave guard) reads
 * it, the notifications panel lists it running and ended, and one boot pass settles it after a
 * reload.
 */
export interface OperationRecord {
  operationId: string
  /** The caller's flow key; the store attaches no meaning to it. */
  flow: string
  /** One line naming the transaction, e.g. "$25 to @alice". */
  summary: string
  /** The operation this one runs inside, e.g. a claim's deposit address. */
  parent?: string
  /**
   * Its owner retries it after a reload: a `local` one interrupted, or a `sent` one the chain
   * dropped, goes back to its owner instead of failing.
   */
  resumable?: boolean
  /**
   * Bookkeeping the user never asked for, such as a deposit address's broadcast: no notification
   * shows it, and leaving the page does not lose it.
   */
  background?: boolean
  state: OperationState
  startedAt: number
  /**
   * When the wallet began proving it. A record that never got here lost nothing when it stopped,
   * so it is dropped rather than failed.
   */
  provingStartedAt?: number
  /**
   * When its screen handed the user off to the notifications panel. From then on the record, not the
   * screen, reports a failure, so one that ends before proving is failed rather than dropped.
   */
  handedOffAt?: number
  txHash?: string
  /** The message a flow failed with. */
  error?: string
  /** The `WalletError` code a flow failed with: a reader tells a retryable failure from a final one. */
  failure?: Pick<Failure, "code">
  cause?: OperationFailureCause
  endedAt?: number
  /** The notifications panel showed its ending. */
  readAt?: number
  /** Cleared from the notifications panel. */
  dismissedAt?: number
}

export type OperationEvent =
  /** The first proof under the record's id began. */
  | { type: "proving"; at: number }
  | { type: "handedOff"; at: number }
  /** Its owner runs a resumable record again, as a fresh attempt; its start and summary stay. */
  | { type: "resumed" }
  /** The flow read what the summary names after it began. */
  | { type: "described"; summary: string }
  /** The flow's record holds the hash. */
  | { type: "sent"; txHash: string }
  | { type: "settled"; at: number; txHash?: string }
  | {
      type: "failed"
      at: number
      error?: string
      failure?: Pick<Failure, "code">
      cause?: OperationFailureCause
    }
  | { type: "read"; at: number }
  | { type: "dismissed"; at: number }

const ended = (r: OperationRecord) => r.state === "settled" || r.state === "failed"

/**
 * The one place an operation changes; `undefined` leaves it as it is.
 * - Only a `local` record proves, is handed off or is sent.
 * - An ended record never changes again, except to be read and cleared.
 * - A resumed record drops what its last attempt stamped.
 */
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
    case "sent":
      return r.state === "local" ? { ...r, state: "sent", txHash: e.txHash } : undefined
    case "settled":
      return ended(r)
        ? undefined
        : { ...r, state: "settled", txHash: e.txHash ?? r.txHash, endedAt: e.at }
    case "failed": {
      if (ended(r)) return undefined
      const { error, failure, cause, at: endedAt } = e
      return { ...r, error, failure, cause, state: "failed", endedAt }
    }
    case "read":
      return r.endedAt !== undefined && r.readAt === undefined ? { ...r, readAt: e.at } : undefined
    case "dismissed":
      return r.endedAt !== undefined && r.dismissedAt === undefined
        ? { ...r, readAt: r.readAt ?? e.at, dismissedAt: e.at }
        : undefined
  }
}
