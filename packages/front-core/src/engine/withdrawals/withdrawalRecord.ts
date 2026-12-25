/**
 * A new withdrawal record, from its burn's facts and its message's. Whatever writes a record from
 * scratch builds it here, so one place decides how a record keeps its message.
 */
import type { WithdrawalRecord } from "../../core/services/bridge/types"
import type { OnNetwork } from "../../types/networkStamp"
import {
  withdrawalMessageFields,
  type WithdrawalMessage,
  type WithdrawalMessageFields,
} from "./withdrawalMessage"

/**
 * What a record holds beside its message: the burn, its phase and its legs. A whole record is not
 * one, so a message fact reaches a new record only as the builder's `message`.
 */
export type WithdrawalBurnFields = Omit<WithdrawalRecord, keyof WithdrawalMessageFields> & {
  [K in keyof WithdrawalMessageFields]?: never
}

/** `message` is left out until something is known of it, as when the burn is about to be sent. */
export function withdrawalRecord(
  burn: OnNetwork<WithdrawalBurnFields>,
  message?: WithdrawalMessage,
): OnNetwork<WithdrawalRecord>
export function withdrawalRecord(
  burn: WithdrawalBurnFields,
  message?: WithdrawalMessage,
): WithdrawalRecord
export function withdrawalRecord(
  burn: WithdrawalBurnFields,
  message: WithdrawalMessage = {},
): WithdrawalRecord {
  return { ...burn, ...withdrawalMessageFields(message) }
}
