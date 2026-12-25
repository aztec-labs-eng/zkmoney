/**
 * What a direct withdrawal pays and lands, however many messages it goes out as. One message is
 * quoted the same way as several.
 */
import type { WithdrawalFee } from "@obsidion/front-core/headless"
import { withdrawalLimit } from "../../limits/withdrawalLimit"
import {
  debitForReceived,
  messagePlans,
  type MessagePlan,
  type MessageTerms,
} from "../../limits/withdrawalMessages"

/** What bounds a withdrawal's debit and its messages. */
export interface WithdrawalBounds {
  /** The portal's `TX_AMOUNT_CAP()`; undefined until it is read. */
  txAmountCap?: bigint
  /** How many messages the withdrawal's transaction carries; one without it. */
  capacity?: number
  /** The account's limit where it is over the published one. */
  verifiedCeiling?: bigint
}

/** The amount as typed: a debit, or what it has to land. */
export type DirectAmount = { debitAtomic: bigint | undefined } | { receivedAtomic: bigint }

export interface DirectQuote {
  /** What leaves the balance, every fee inside it; undefined with no amount. */
  debitAtomic: bigint | undefined
  /** The whole fee: one message's while there is no plan. */
  feeAtomic: bigint
  /** The transaction's one tip. */
  proverTip: bigint
  /** Undefined with no amount, for one over the limit, and when a message would land nothing. */
  plan: MessagePlan | undefined
  /** Within the limit, but a message would land nothing. */
  belowFee: boolean
  /** The tip asked for fits in none of its messages, so it goes out without one. */
  tipRefused: boolean
}

/**
 * Quotes `amount` on what each message pays, at `fee`'s prover tip. An amount over the limit is
 * quoted as one message, which cannot be sent. Several messages with no room for the tip go out
 * without it; one message with no room for it is under its fee.
 */
export function quoteDirectWithdrawal(
  amount: DirectAmount,
  { txAmountCap, capacity, verifiedCeiling }: WithdrawalBounds,
  fee: Pick<WithdrawalFee, "withdrawalFee" | "withdrawalRelayerTip" | "proverTip">,
): DirectQuote {
  const { withdrawalFee, withdrawalRelayerTip } = fee
  const perMessage = withdrawalFee + withdrawalRelayerTip
  const limit = withdrawalLimit(txAmountCap, undefined, verifiedCeiling, capacity)
  // An unread maximum splits nothing: the send reads it, and refuses a debit over it.
  const messageMax = txAmountCap ?? limit
  const terms: MessageTerms = {
    withdrawalFee,
    withdrawalRelayerTip,
    txAmountCap: messageMax,
    capacity: capacity ?? 1,
  }

  /** The debit that lands what was typed, at a tip that comes out of it too. */
  const debitAt = (proverTip: bigint): bigint | undefined => {
    if ("debitAtomic" in amount) return amount.debitAtomic
    const landing = amount.receivedAtomic + proverTip
    const asOne = landing + perMessage
    if (asOne > limit) return asOne
    return debitForReceived(landing, messageMax, perMessage) ?? asOne
  }
  const at = (proverTip: bigint) => {
    const debitAtomic = debitAt(proverTip)
    const fits = debitAtomic !== undefined && debitAtomic <= limit
    const plans = fits ? messagePlans(debitAtomic, terms, proverTip || undefined) : undefined
    return { debitAtomic, fits, plans }
  }

  const asked = at(fee.proverTip)
  const several = (asked.plans?.standard.messages.length ?? 0) > 1
  const tipRefused = several && fee.proverTip > 0n && !asked.plans?.faster
  const proverTip = tipRefused ? 0n : fee.proverTip
  const { debitAtomic, fits, plans } = tipRefused ? at(proverTip) : asked
  const plan = proverTip > 0n ? plans?.faster : plans?.standard
  return {
    debitAtomic,
    feeAtomic: plan?.feeAtomic ?? perMessage + proverTip,
    proverTip,
    plan,
    belowFee: fits && !plan,
    tipRefused,
  }
}
