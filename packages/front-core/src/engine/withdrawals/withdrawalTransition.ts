import { isHash, type Hex } from "viem"
import { WalletError, type ErrorCode, type Failure } from "../errors"
import {
  WITHDRAWAL_RECORD_VERSION,
  WITHDRAWAL_TERMINAL_PHASES,
  type WithdrawalPhase,
  type WithdrawalRecord,
  type WithdrawalRelay,
} from "../../core/services/bridge/types"

/** What a burn's recovery data says it paid: the executor, and that executor's fee. */
export interface BurnExecutor {
  executor: Hex
  withdrawalFee: bigint
}

/** The fields a `patch` sets; it names the phase the writer means the record to hold. */
export type WithdrawalPatch = Partial<WithdrawalRecord> & Pick<WithdrawalRecord, "phase">

/**
 * What changes a withdrawal record. The flows and the tracker write `patch` and `mined`, and the
 * tracker writes `unspent`; the release requests write `relaySent` and `relaySettled`; the reorg
 * pass writes `demoted`, `revived` and `burnDropped`; boot writes `interrupted`; the rescan writes
 * `executorMigrated`. A `patch`, `unspent` or `relaySent` carries the record's `reorgEpoch` as its
 * writer read it.
 */
export type WithdrawalEvent =
  | { type: "patch"; fields: WithdrawalPatch }
  /** `rawAmount` keeps the record's own value when absent. */
  | { type: "mined"; l2TxHash: string; blockNumber: number; rawAmount?: string }
  /** L1 read the burn unspent in `finalizing_l1`, so its release came after. */
  | { type: "unspent"; reorgEpoch?: number }
  /** The tx `txHash` requests the release again. Written before the node takes the tx. */
  | { type: "relaySent"; txHash: string; relay: WithdrawalRelay; reorgEpoch?: number }
  /** Where the tx of a `relaySent` ended: on chain for good, or dropped. */
  | { type: "relaySettled"; txHash: string; landed: boolean }
  /** A reorg: back one phase, or `failed` when the burn dropped. */
  | { type: "demoted"; droppedBurn?: boolean }
  /** A dropped-burn failure whose burn is on chain after all. */
  | { type: "revived" }
  /** When the burn first read as dropped; `undefined` clears it. */
  | { type: "burnDropped"; at: number | undefined }
  /** A pre-mine row the tab closed on before its burn was sent. */
  | { type: "interrupted" }
  /** Stamps the burn's executor (and its fee, where the record names none) on a version 1 record. */
  | { type: "executorMigrated"; burn?: BurnExecutor }

/** Phases reached only by observing the L1 release; nothing local outranks or unwinds them. */
const RELEASED_PHASES: ReadonlySet<WithdrawalPhase> = new Set<WithdrawalPhase>([
  "bridging",
  "recoverable",
  "recovered",
  "done",
])

/** Phases a release settled for good. A dropped burn's `failed` can still come back. */
const SETTLED_PHASES: ReadonlySet<WithdrawalPhase> = new Set<WithdrawalPhase>(["done", "recovered"])

/** What a reorg can still undo: a mined burn not yet released. */
export function isDemotable(phase: WithdrawalPhase): boolean {
  return !RELEASED_PHASES.has(phase) && phase !== "failed" && phase !== "submitting"
}

/** The first terminal entry's time sticks. */
function stampTerminal(record: WithdrawalRecord, now: number): WithdrawalRecord {
  return WITHDRAWAL_TERMINAL_PHASES.has(record.phase) && !record.endTime
    ? { ...record, endTime: now }
    : record
}

/**
 * The one place a withdrawal record changes; `undefined` leaves it as it is.
 * - Once a reorg demoted the record (`reorgEpoch > 0`), a `patch` or `unspent` from another epoch
 *   is ignored.
 * - A `patch` never moves a `done` or `recovered` record to another phase.
 * - `unspent` stamps `unspentAt` once, in `finalizing_l1`; a reorg clears it.
 * - `relaySent` applies only in `finalizing_l1`, with no request in flight, to a request later than
 *   the record's own. `relaySettled` applies only to the tx in flight: a landed request becomes
 *   `relay`, and a dropped one leaves `relay` as it was.
 * - `demoted` refuses a released, failed or pre-mine record; `revived` takes only a dropped-burn
 *   failure; `burnDropped` sets only on a demotable record and never moves a recorded time.
 * - Entering a terminal phase stamps `endTime` once.
 */
export function withdrawalTransition(
  record: WithdrawalRecord,
  event: WithdrawalEvent,
  now: number,
): WithdrawalRecord | undefined {
  const epoch = record.reorgEpoch ?? 0
  switch (event.type) {
    case "patch":
      if (epoch > 0 && (event.fields.reorgEpoch ?? 0) !== epoch) return undefined
      if (SETTLED_PHASES.has(record.phase) && event.fields.phase !== record.phase) return undefined
      return stampTerminal({ ...record, ...event.fields, localId: record.localId }, now)
    case "mined":
      // A malformed hash would read as "burn not found" in every later lookup.
      if (!isHash(event.l2TxHash))
        throw new WalletError(
          "invariant",
          `withdrawal: l2TxHash is not a 32-byte hex hash (${event.l2TxHash})`,
        )
      return {
        ...record,
        l2TxHash: event.l2TxHash,
        blockNumber: event.blockNumber,
        rawAmount: event.rawAmount ?? record.rawAmount,
        phase: "l2_mined",
        minedAt: record.minedAt ?? now,
      }
    case "unspent":
      if (epoch > 0 && (event.reorgEpoch ?? 0) !== epoch) return undefined
      if (record.phase !== "finalizing_l1" || record.unspentAt !== undefined) return undefined
      return { ...record, unspentAt: now }
    case "relaySent":
      if (epoch > 0 && (event.reorgEpoch ?? 0) !== epoch) return undefined
      if (record.phase !== "finalizing_l1" || record.sentRelay) return undefined
      if (record.relay && event.relay.attempt <= record.relay.attempt) return undefined
      return { ...record, sentRelay: { ...event.relay, txHash: event.txHash } }
    case "relaySettled": {
      if (record.sentRelay?.txHash !== event.txHash) return undefined
      const { requestId, deadline, attempt } = record.sentRelay
      const relay = event.landed ? { requestId, deadline, attempt } : record.relay
      return { ...record, relay, sentRelay: undefined }
    }
    case "demoted":
      if (!isDemotable(record.phase)) return undefined
      // `finalizeTxHash` and `unspentAt` name a release and a read the reorg invalidated.
      return event.droppedBurn
        ? {
            ...record,
            phase: "failed",
            reorgEpoch: epoch + 1,
            endTime: now,
            droppedBurn: true,
            burnDroppedAt: undefined,
            failure: { code: "withdrawal.reorged" },
            finalizeTxHash: undefined,
            unspentAt: undefined,
          }
        : {
            ...record,
            phase: record.phase === "finalizing_l1" ? "awaiting_proven" : "l2_mined",
            reorgEpoch: epoch + 1,
            endTime: undefined,
            burnDroppedAt: undefined,
            phaseEnteredAt: now,
            finalizeTxHash: undefined,
            unspentAt: undefined,
          }
    case "revived":
      if (record.phase !== "failed" || !record.droppedBurn) return undefined
      return {
        ...record,
        phase: "l2_mined",
        reorgEpoch: epoch + 1,
        revivedFrom: epoch,
        revivedAt: now,
        phaseEnteredAt: now,
        endTime: undefined,
        failure: undefined,
        droppedBurn: undefined,
        burnDroppedAt: undefined,
        unspentAt: undefined,
      }
    case "burnDropped": {
      const recorded = record.burnDroppedAt !== undefined
      if (event.at === undefined)
        return recorded ? { ...record, burnDroppedAt: undefined } : undefined
      if (recorded || !isDemotable(record.phase)) return undefined
      return { ...record, burnDroppedAt: event.at }
    }
    case "interrupted":
      if (record.phase !== "submitting" || record.l2TxHash) return undefined
      return stampTerminal(
        { ...record, phase: "failed", failure: { code: "withdrawal.interrupted" } },
        now,
      )
    case "executorMigrated": {
      if ((record.version ?? 1) >= WITHDRAWAL_RECORD_VERSION) return undefined
      const { burn } = event
      const unstamped = record.deployment && !record.deployment.executor
      if (unstamped && !burn) return undefined
      return {
        ...record,
        version: WITHDRAWAL_RECORD_VERSION,
        ...(record.deployment && burn
          ? { deployment: { ...record.deployment, executor: burn.executor } }
          : {}),
        ...(burn && !record.withdrawalFee && burn.withdrawalFee > 0n
          ? { withdrawalFee: burn.withdrawalFee.toString() }
          : {}),
      }
    }
  }
}

/** The words a failed withdrawal carried before failures were codes, by the code each one is. */
const FAILURE_TEXTS: readonly (readonly [RegExp, ErrorCode])[] = [
  [/^This withdrawal was interrupted before it finished\./, "withdrawal.interrupted"],
  [/^Withdrawal transaction dropped in a reorg$/, "withdrawal.reorged"],
  [/^The withdrawal transaction was dropped or reverted\./, "withdrawal.dropped"],
  [/not the active zk\.money tab/i, "withdrawal.inactiveTab"],
  [/^This transaction was not sent\. Please try again later\.$/, "sponsorship.paused"],
  [/^This transaction was not sent\. Aztec network fees are too high/, "sponsorship.feesTooHigh"],
  [
    /^This transaction was not sent: the account has no sponsored transactions left/,
    "sponsorship.allowanceExhausted",
  ],
]

/** A failure's text as its code: the text stays as debug detail when no code names it. */
export function withdrawalFailure(text: string): Failure {
  const code = FAILURE_TEXTS.find(([pattern]) => pattern.test(text))?.[1]
  if (code) return { code }
  return text === "Withdrawal failed"
    ? { code: "withdrawal.failed" }
    : { code: "withdrawal.failed", detail: text }
}
