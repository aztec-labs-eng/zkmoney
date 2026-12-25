import { isHash, type Hex } from "viem"
import { WalletError, type ErrorCode, type Failure } from "../errors"
import {
  WITHDRAWAL_RECORD_VERSION,
  WITHDRAWAL_TERMINAL_PHASES,
  type WithdrawalPhase,
  type WithdrawalRecord,
} from "../../core/services/bridge/types"
import { RELEASED_PHASES, withdrawalMessages, withMessageFacts } from "./withdrawalMessage"
import {
  burnMoved,
  messagesAfter,
  recoveredEnding,
  sameHash,
  settledMessages,
  unbound,
  unobserved,
  type BurnSeen,
  type SpentMessage,
  type WithdrawalMessageEvent,
} from "./withdrawalMessageEvents"
import type { WithdrawalBurnFields } from "./withdrawalRecord"

/** What a burn's recovery data says it paid: the executor, and that executor's fee. */
export interface BurnExecutor {
  executor: Hex
  withdrawalFee: bigint
}

/**
 * The fields a `patch` sets; it names the phase the writer means the record to hold. None is a
 * message's, nor one a message rests on: the burn's transaction and amount change by `stamped` and
 * `mined`, which carry the messages along.
 */
export type WithdrawalPatch = Partial<Omit<WithdrawalBurnFields, "l2TxHash" | "rawAmount">> &
  Pick<WithdrawalRecord, "phase"> & { l2TxHash?: never; rawAmount?: never }

/**
 * What changes a withdrawal record. A flow writes `stamped` as it sends the burn; it and the
 * tracker write `patch`, `mined`, `submissionFailed` and the messages' events, and the tracker
 * writes `unspent` and `settled`. A later burn the node refuses writes `stillPending`; the reorg
 * pass writes `demoted`, `revived` and `burnDropped`; boot writes `interrupted`; the rescan writes
 * `executorMigrated` and `reconciled`. A `patch`, `mined` or `unspent` carries the record's
 * `reorgEpoch` as its writer read it.
 */
export type WithdrawalEvent =
  | WithdrawalMessageEvent
  | { type: "patch"; fields: WithdrawalPatch }
  /** The burn's tx, saved before the node takes it. */
  | { type: "stamped"; l2TxHash: Hex; expiresAtMs?: number }
  /** `rawAmount` and `relayerTip` keep the record's own values when absent. */
  | {
      type: "mined"
      l2TxHash: string
      blockNumber: number
      reorgEpoch?: number
      rawAmount?: string
      relayerTip?: string
    }
  /** The burn never went out, or its receipt says it is dropped or reverted. */
  | ({ type: "submissionFailed"; failure: Failure } & BurnSeen)
  /** A node still holds the burn of a `failed` record. */
  | ({ type: "stillPending" } & BurnSeen)
  /** L1 read the burn unspent in `finalizing_l1`, so its release came after. */
  | { type: "unspent"; reorgEpoch?: number }
  /** One read of L1 showed every message spent, so the withdrawal moves past its release. */
  | ({
      type: "settled"
      spent: readonly SpentMessage[]
      fields: WithdrawalPatch & { phase: "done" | "recovered" | "swapping" }
    } & BurnSeen)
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

/** Phases a release settled for good. A dropped burn's `failed` can still come back. */
const SETTLED_PHASES: ReadonlySet<WithdrawalPhase> = new Set<WithdrawalPhase>(["done", "recovered"])

/** Whether L1 released any of the burn, which then landed whatever a node says of it. */
export const anyReleased = (record: Pick<WithdrawalRecord, "messages">): boolean =>
  withdrawalMessages(record).some((m) => m.released)

/** What a reorg can still undo: a mined burn L1 released no part of. */
function isDemotable(record: Pick<WithdrawalRecord, "phase" | "messages">): boolean {
  const { phase } = record
  if (RELEASED_PHASES.has(phase) || phase === "failed" || phase === "submitting") return false
  return !anyReleased(record)
}

/** The first terminal entry's time sticks. */
function stampTerminal(record: WithdrawalRecord, now: number): WithdrawalRecord {
  return WITHDRAWAL_TERMINAL_PHASES.has(record.phase) && !record.endTime
    ? { ...record, endTime: now }
    : record
}

/** `fields` may be a whole record its writer read earlier, whose burn is no longer this one's. */
function patched(record: WithdrawalRecord, fields: WithdrawalPatch, now: number): WithdrawalRecord {
  const { localId, l2TxHash, rawAmount, messages } = record
  return stampTerminal({ ...record, ...fields, localId, l2TxHash, rawAmount, messages }, now)
}

/**
 * The one place a withdrawal record changes; `undefined` leaves it as it is.
 * - Past the record's first epoch (`reorgEpoch > 0`), a `patch` or `unspent` from another epoch is
 *   ignored.
 * - `settled` alone moves a record past its release: from `finalizing_l1`, while its burn is the one
 *   its writer read, and with every message in what L1 showed spent. A `patch` does so only to
 *   `recovered`, for a release the user's own recovery made, once every message is released.
 * - A `patch` never moves a `done` or `recovered` record to another phase. A `messageOutcome` makes a
 *   `done` one `recovered`, at the time it ended, once it says so of every message: the release was
 *   not read as the record ended.
 * - `stamped`, `mined` and `submissionFailed` take only a `submitting` record, and the last two only
 *   while its burn is the one their writer read: neither rewinds nor fails a burn that moved on.
 * - `reconciled` is refused once the record ended: its messages are then what it ended with.
 * - Neither `submissionFailed` nor a `patch` fails a burn L1 released any of.
 * - A second transaction, a demotion, a revival or a `stillPending` starts another epoch, and drops
 *   what was read of each message's release and what the user sent for it. Only a second
 *   transaction unbinds the messages: their IDs and requests are of the first.
 * - `unspent` stamps `unspentAt` once, in `finalizing_l1`; a reorg clears it.
 * - `demoted` refuses a failed or pre-mine record and one with a released message; `revived` takes
 *   only a dropped-burn failure, and `stillPending` any failure; `burnDropped` sets only on a
 *   demotable record and never moves a recorded time.
 * - Entering a terminal phase stamps `endTime` once.
 */
export function withdrawalTransition(
  record: WithdrawalRecord,
  event: WithdrawalEvent,
  now: number,
): WithdrawalRecord | undefined {
  const epoch = record.reorgEpoch ?? 0
  switch (event.type) {
    case "bound":
    case "reconciled":
    case "messageReleased":
    case "manualRelease": {
      if (event.type === "reconciled" && WITHDRAWAL_TERMINAL_PHASES.has(record.phase))
        return undefined
      const messages = messagesAfter(record, event)
      return messages && { ...record, messages }
    }
    case "messageOutcome": {
      const messages = messagesAfter(record, event)
      const ending =
        record.phase === "done" && recoveredEnding(messages?.map((m) => m.outcome) ?? [])
      return messages && { ...record, messages, ...ending }
    }
    case "patch": {
      const { fields } = event
      if (epoch > 0 && (fields.reorgEpoch ?? 0) !== epoch) return undefined
      if (SETTLED_PHASES.has(record.phase) && fields.phase !== record.phase) return undefined
      if (fields.phase === "failed" && anyReleased(record)) return undefined
      if (RELEASED_PHASES.has(fields.phase)) {
        if (withdrawalMessages(record).some((m) => !m.released)) return undefined
        if (!RELEASED_PHASES.has(record.phase) && fields.phase !== "recovered") return undefined
      }
      return patched(record, fields, now)
    }
    case "settled": {
      if (record.phase !== "finalizing_l1" || burnMoved(record, event)) return undefined
      const messages = settledMessages(record, event.spent)
      return messages && patched({ ...record, messages }, event.fields, now)
    }
    case "stamped": {
      if (record.phase !== "submitting") return undefined
      // The same transaction again keeps what this stamp leaves out.
      const repeats = sameHash(record.l2TxHash, event.l2TxHash)
      const replaces = record.l2TxHash !== undefined && !repeats
      return {
        ...record,
        l2TxHash: event.l2TxHash,
        expiresAtMs: event.expiresAtMs ?? (repeats ? record.expiresAtMs : undefined),
        reorgEpoch: replaces ? epoch + 1 : record.reorgEpoch,
        messages: replaces ? unbound(record.messages) : withdrawalMessages(record),
      }
    }
    case "submissionFailed":
      if (record.phase !== "submitting" || burnMoved(record, event) || anyReleased(record))
        return undefined
      return stampTerminal({ ...record, phase: "failed", failure: event.failure }, now)
    case "stillPending":
      if (record.phase !== "failed" || burnMoved(record, event)) return undefined
      return {
        ...record,
        phase: "submitting",
        reorgEpoch: epoch + 1,
        failure: undefined,
        endTime: undefined,
        droppedBurn: undefined,
        burnDroppedAt: undefined,
        unspentAt: undefined,
        // The tracker reads these again from the burn's receipt, which moves it on to mined.
        blockNumber: undefined,
        phaseEnteredAt: undefined,
        messages: unobserved(record.messages),
      }
    case "mined":
      // A malformed hash would read as "burn not found" in every later lookup.
      if (!isHash(event.l2TxHash))
        throw new WalletError(
          "invariant",
          `withdrawal: l2TxHash is not a 32-byte hex hash (${event.l2TxHash})`,
        )
      if (record.phase !== "submitting" || burnMoved(record, { reorgEpoch: undefined, ...event }))
        return undefined
      return withMessageFacts({
        ...record,
        l2TxHash: event.l2TxHash,
        blockNumber: event.blockNumber,
        rawAmount: event.rawAmount ?? record.rawAmount,
        relayerTip: event.relayerTip ?? record.relayerTip,
        phase: "l2_mined",
        minedAt: record.minedAt ?? now,
        // Past the first epoch the release's wait counts from here, not from `minedAt`.
        phaseEnteredAt: epoch > 0 ? now : record.phaseEnteredAt,
      })
    case "unspent":
      if (epoch > 0 && (event.reorgEpoch ?? 0) !== epoch) return undefined
      if (record.phase !== "finalizing_l1" || record.unspentAt !== undefined) return undefined
      return { ...record, unspentAt: now }
    case "demoted": {
      if (!isDemotable(record)) return undefined
      const messages = unobserved(record.messages)
      return event.droppedBurn
        ? {
            ...record,
            phase: "failed",
            reorgEpoch: epoch + 1,
            endTime: now,
            droppedBurn: true,
            burnDroppedAt: undefined,
            failure: { code: "withdrawal.reorged" },
            messages,
            unspentAt: undefined,
          }
        : {
            ...record,
            phase: record.phase === "finalizing_l1" ? "awaiting_proven" : "l2_mined",
            reorgEpoch: epoch + 1,
            endTime: undefined,
            burnDroppedAt: undefined,
            phaseEnteredAt: now,
            messages,
            unspentAt: undefined,
          }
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
        messages: unobserved(record.messages),
        unspentAt: undefined,
      }
    case "burnDropped": {
      const recorded = record.burnDroppedAt !== undefined
      if (event.at === undefined)
        return recorded ? { ...record, burnDroppedAt: undefined } : undefined
      if (recorded || !isDemotable(record)) return undefined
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
