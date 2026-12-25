/**
 * Storage migration: a withdrawal stored without its `messages` reads as one of one message. One of
 * one message is stored with the older fields beside the list, so an older build still reads and
 * updates it after a rollback. Remove when no supported build older than the one that writes
 * `messages` remains and the rollup migration (ZKM-1625) reads no withdrawal stored by one.
 */
import type { WithdrawalRecord } from "../core/services/bridge/types"
import { decodeRecord, encodeRecord } from "../engine/store/persistentStore"
import {
  RELEASED_PHASES,
  withdrawalMessage,
  withdrawalMessages,
  withMessageFacts,
  type WithdrawalMessageFacts,
  type WithdrawalMessageFields,
} from "../engine/withdrawals/withdrawalMessage"

/** A withdrawal as any build stored it. */
export type StoredWithdrawal = Omit<WithdrawalRecord, keyof WithdrawalMessageFields> &
  WithdrawalMessageFacts &
  Partial<WithdrawalMessageFields>

/**
 * The one read of a stored withdrawal. An older build changes only the older fields of a one-message
 * record and keeps the list it does not know, so those fields win. What it cannot say stays on the
 * message: a manual release still pending, or one that failed. It follows only the first of several
 * messages and settles the record on that one's release, so such a record waits on L1 again.
 */
export function liftWithdrawal(stored: StoredWithdrawal): WithdrawalRecord {
  const {
    withdrawalId,
    finalizationRequest,
    l1TxHash,
    releasedIn,
    receivedAmount,
    finalizeTxHash,
    messages = [{ released: false }],
    ...burn
  } = stored
  const record = { ...burn, messages }
  if (messages.length !== 1) {
    if (!RELEASED_PHASES.has(record.phase) || messages.every((m) => m.released)) return record
    const { endTime: _end, recoveryTxHash: _tx, recoveryTarget: _target, ...waiting } = record
    return { ...waiting, phase: "finalizing_l1" }
  }
  const release = { l1TxHash, releasedIn, receivedAmount }
  return withMessageFacts(record, { withdrawalId, finalizationRequest, ...release, finalizeTxHash })
}

/** The store's `decode`. */
export const decodeWithdrawal = (raw: string): WithdrawalRecord =>
  liftWithdrawal(decodeRecord(raw) as StoredWithdrawal)

/** The store's `encode`. An older build cannot read a record of several messages. */
export function encodeWithdrawal(record: WithdrawalRecord): string {
  const { messages, ...burn } = record
  if (withdrawalMessages(record).length !== 1) return encodeRecord(record)
  const { outcome } = messages[0]
  const recovery = outcome?.kind === "recovered" && {
    recoveryTxHash: outcome.l1TxHash,
    recoveryTarget: outcome.beneficiary,
  }
  return encodeRecord({ ...burn, ...withdrawalMessage(record), ...recovery, messages })
}
