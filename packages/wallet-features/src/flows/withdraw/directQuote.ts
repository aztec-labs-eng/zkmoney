/** What a direct withdrawal costs, for the one message or the several it goes out as. */
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import type { WithdrawalFee } from "@obsidion/front-core/headless"
import { withdrawalLimit } from "../../limits/withdrawalLimit"
import {
  debitForReceived,
  messageAmounts,
  messagePlans,
  type MessagePlan,
  type MessageTerms,
} from "../../limits/withdrawalMessages"

/** What the screen has read of a direct withdrawal's bounds. */
export interface DirectReads {
  /** The portal's `TX_AMOUNT_CAP()`. */
  txAmountCap?: bigint
  /** How many messages one transaction carries. */
  capacity?: number
  /** The account's verified limit, once its reads land; undefined where the published one applies. */
  verifiedCeiling?: bigint
}

/** What bounds a withdrawal, as the functions of `limits/withdrawalLimit` take it. */
export type WithdrawalBounds = [
  txAmountCap: bigint | undefined,
  decimals?: number,
  verifiedCeiling?: bigint,
  capacity?: number,
]

/**
 * What bounds a direct withdrawal's debit. The verified limit waits for the network's maximum: until
 * then the withdrawal is one message of the published limit at most.
 */
export const directLimits = ({
  txAmountCap,
  capacity,
  verifiedCeiling,
}: DirectReads): WithdrawalBounds => [
  txAmountCap,
  DEFAULT_DECIMALS,
  txAmountCap === undefined ? undefined : verifiedCeiling,
  capacity,
]

/** The amount typed: what leaves the wallet, or what lands. */
interface DirectAmount {
  side: "from" | "to"
  atomic: bigint
}

/** The tip Faster pays, zero where it is not offered, and whether it is the speed picked. */
interface DirectSpeed {
  offeredTip: bigint
  faster: boolean
}

export interface DirectQuote {
  /** What leaves the wallet: for an amount typed in To, what lands it. */
  debitAtomic: bigint
  /** What lands it in as many messages as it needs, even more than it may take: the limit counts it. */
  neededAtomic: bigint
  /** The messages it goes out as, unless one of them would land nothing or it takes too many. */
  plan: MessagePlan | undefined
  /** The plan's whole fee; one message's for an amount that has no plan. */
  feeAtomic: bigint
  /** The transaction's one tip: none at Standard, or where Faster is refused. */
  proverTip: bigint
  /** A message would land nothing. */
  belowFee: boolean
  /** Faster is refused, whichever speed is picked: none of its messages has room for the tip. */
  tipRefused: boolean
}

/**
 * What a direct withdrawal's messages are planned on. It is one message until its capacity is read,
 * and one of the published limit at most until the network's maximum is.
 */
const directBounds = ({ txAmountCap, capacity = 1 }: DirectReads) =>
  txAmountCap === undefined
    ? { txAmountCap: withdrawalLimit(undefined), capacity: 1 }
    : { txAmountCap, capacity }

/**
 * Quotes the amount typed at the speed picked, or at Standard where Faster is refused. One message
 * with no room for the tip is under its fee instead.
 */
export function quoteDirect(
  { side, atomic }: DirectAmount,
  reads: DirectReads,
  fee: Pick<WithdrawalFee, "withdrawalFee" | "withdrawalRelayerTip">,
  { offeredTip, faster }: DirectSpeed,
): DirectQuote {
  const { withdrawalFee, withdrawalRelayerTip } = fee
  const { txAmountCap, capacity } = directBounds(reads)
  const terms: MessageTerms = { txAmountCap, capacity, withdrawalFee, withdrawalRelayerTip }
  const perMessage = withdrawalFee + withdrawalRelayerTip
  const at = (proverTip: bigint): DirectQuote => {
    const oneFee = perMessage + proverTip
    const exact =
      side === "from" ? atomic : debitForReceived(atomic + proverTip, txAmountCap, perMessage) ?? 0n
    const count = messageAmounts(exact, txAmountCap, capacity)?.length ?? 0
    // A To that no plan lands still shows what one message of it would debit.
    const debitAtomic = count > 0 || side === "from" ? exact : atomic + oneFee
    const plans = count > 0 ? messagePlans(debitAtomic, terms, proverTip) : undefined
    const plan = plans?.faster
    return {
      debitAtomic,
      neededAtomic: exact > 0n ? exact : debitAtomic,
      plan,
      feeAtomic: plan?.feeAtomic ?? oneFee,
      proverTip,
      belowFee: count > 0 && !plan,
      tipRefused: count > 1 && !!plans && !plan,
    }
  }
  const tipped = at(offeredTip)
  const { tipRefused } = tipped
  return faster && !tipRefused ? tipped : { ...at(0n), tipRefused }
}
