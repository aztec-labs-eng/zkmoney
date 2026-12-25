/** What a direct withdrawal costs, for the one message or the several it goes out as. */
import type { WithdrawalFee } from "@obsidion/front-core/headless"
import { withdrawalLimit } from "../../limits/withdrawalLimit"
import {
  debitForReceived,
  messageAmounts,
  messagePlans,
  type MessageTerms,
} from "../../limits/withdrawalMessages"

/** What the screen has read of a direct withdrawal's bounds. */
export interface DirectReads {
  /** The portal's `TX_AMOUNT_CAP()`. */
  txAmountCap?: bigint
  /** How many messages one transaction carries, once the sponsored rail is ready. */
  capacity?: number
}

type DirectFee = Pick<WithdrawalFee, "withdrawalFee" | "withdrawalRelayerTip" | "proverTip">

export interface DirectQuote {
  /** The whole fee; one message's for an amount that has no plan. */
  feeAtomic: bigint
  /** The transaction's one tip. */
  proverTip: bigint
  /** A message would land nothing. */
  belowFee: boolean
  /** None of the messages has room for the tip, so they go out without it. */
  tipRefused: boolean
}

/**
 * What a direct withdrawal's messages are planned on. It is one message until its capacity is read,
 * and one of the published limit at most until the network's maximum is.
 */
export const directBounds = ({ txAmountCap, capacity = 1 }: DirectReads) =>
  txAmountCap === undefined
    ? { txAmountCap: withdrawalLimit(undefined), capacity: 1 }
    : { txAmountCap, capacity }

/** Quotes a debit of `debitAtomic`. One message with no room for the tip is under its fee. */
export function quoteDirect(debitAtomic: bigint, reads: DirectReads, fee: DirectFee): DirectQuote {
  const { withdrawalFee, withdrawalRelayerTip } = fee
  const terms: MessageTerms = { ...directBounds(reads), withdrawalFee, withdrawalRelayerTip }
  const count = messageAmounts(debitAtomic, terms.txAmountCap, terms.capacity)?.length ?? 0
  const plans = messagePlans(debitAtomic, terms, fee.proverTip)
  const tipRefused = count > 1 && !!plans && !plans.faster
  const proverTip = tipRefused ? 0n : fee.proverTip
  const plan = tipRefused ? plans?.standard : plans?.faster
  return {
    feeAtomic: plan?.feeAtomic ?? withdrawalFee + withdrawalRelayerTip + proverTip,
    proverTip,
    belowFee: count > 0 && !plan,
    tipRefused,
  }
}

/** The debit that lands exactly `receivedAtomic`: one message's when no plan can land it. */
export function directDebit(receivedAtomic: bigint, reads: DirectReads, fee: DirectFee): bigint {
  const { txAmountCap, capacity } = directBounds(reads)
  const perMessage = fee.withdrawalFee + fee.withdrawalRelayerTip
  const at = (proverTip: bigint) => {
    const landing = receivedAtomic + proverTip
    const debit = debitForReceived(landing, txAmountCap, perMessage)
    return debit !== undefined && messageAmounts(debit, txAmountCap, capacity)
      ? debit
      : landing + perMessage
  }
  const debit = at(fee.proverTip)
  return quoteDirect(debit, reads, fee).tipRefused ? at(0n) : debit
}
