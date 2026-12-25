/**
 * A withdrawal's message: what its burn sent to L1, and what became of it there. A record keeps the
 * facts of its one message among its own fields: read and write them through this file.
 */
import type { WithdrawalRecord } from "../../core/services/bridge/types"

/** The record fields that hold its message. */
export type WithdrawalMessageFields = Pick<
  WithdrawalRecord,
  | "withdrawalId"
  | "finalizationRequest"
  | "l1TxHash"
  | "releasedIn"
  | "receivedAmount"
  | "finalizeTxHash"
>

/** A message's identity, its release on L1, and the release the user sent for it. */
export type WithdrawalMessage = Readonly<WithdrawalMessageFields>

/** The record's one message. */
export function withdrawalMessage(record: WithdrawalMessageFields): WithdrawalMessage {
  return {
    withdrawalId: record.withdrawalId,
    finalizationRequest: record.finalizationRequest,
    l1TxHash: record.l1TxHash,
    releasedIn: record.releasedIn,
    receivedAmount: record.receivedAmount,
    finalizeTxHash: record.finalizeTxHash,
  }
}

/**
 * The fields that change a record's message, for a patch or a new record to spread. A fact `changes`
 * leaves out keeps its stored value, and one it sets to `undefined` is cleared. One write makes one
 * call, with all its changes.
 */
export function withdrawalMessageFields(changes: WithdrawalMessage): WithdrawalMessageFields {
  return { ...changes }
}
