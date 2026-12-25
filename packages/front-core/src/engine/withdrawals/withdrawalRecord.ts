/**
 * A new withdrawal record, from its burn's facts and its message's. Whatever writes a record from
 * scratch builds it here, so one place decides how a record keeps its message.
 */
import type { WithdrawalRecord } from "../../core/services/bridge/types"
import type { OnNetwork } from "../../types/networkStamp"
import {
  withMessageFacts,
  type WithdrawalMessageFacts,
  type WithdrawalMessageFields,
} from "./withdrawalMessage"

/** What a record holds beside its messages: the burn, its phase and its legs. */
export type WithdrawalBurnFields = Omit<WithdrawalRecord, keyof WithdrawalMessageFields>

/** `message` is left out until something is known of it, as when the burn is about to be sent. */
export function withdrawalRecord(
  burn: OnNetwork<WithdrawalBurnFields>,
  message?: WithdrawalMessageFacts,
): OnNetwork<WithdrawalRecord>
export function withdrawalRecord(
  burn: WithdrawalBurnFields,
  message?: WithdrawalMessageFacts,
): WithdrawalRecord
export function withdrawalRecord(
  burn: WithdrawalBurnFields,
  message?: WithdrawalMessageFacts,
): WithdrawalRecord {
  return withMessageFacts({ ...burn, messages: [{ released: false }] }, message)
}
