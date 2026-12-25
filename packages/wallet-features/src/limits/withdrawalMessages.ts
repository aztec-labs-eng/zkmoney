/** How a withdrawal goes out: as the messages of one transaction, each within the portal's cap. */
import type { WithdrawalFee } from "@obsidion/front-core/headless"

/** What bounds a withdrawal's messages, and what each of them pays. */
export interface MessageTerms
  extends Pick<WithdrawalFee, "withdrawalFee" | "withdrawalRelayerTip"> {
  /** The portal's `TX_AMOUNT_CAP()`, the most one message debits; undefined until it is read. */
  txAmountCap: bigint | undefined
  /** How many messages one transaction can carry. */
  capacity: number
}

/** One withdrawal message. */
export interface WithdrawalMessage {
  /** What it debits, its fees and its tip included. */
  amountAtomic: bigint
  /** Its prover tip: zero on every message but the one that holds it. */
  proverTipAtomic: bigint
}

/** A withdrawal at one speed. */
export interface MessagePlan {
  messages: readonly WithdrawalMessage[]
  /** The whole fee, which comes out of the messages. */
  feeAtomic: bigint
}

/** A withdrawal at each speed it can go out at. */
export interface MessagePlans {
  standard: MessagePlan
  /** Undefined when no tip is offered, or when no message can hold it. */
  faster: MessagePlan | undefined
}

const ceilDiv = (a: bigint, b: bigint): bigint => (a + b - 1n) / b

/**
 * The amounts of the fewest messages of at most `txAmountCap` that add up to `debitAtomic`, as equal
 * as they go: the first ones take what does not divide, a base unit each. Undefined when there is
 * nothing to debit, when a message can hold nothing, while the cap is unread, and when one
 * transaction cannot carry that many.
 */
export function messageAmounts(
  debitAtomic: bigint,
  txAmountCap: bigint | undefined,
  capacity: number,
): bigint[] | undefined {
  if (debitAtomic <= 0n || txAmountCap === undefined || txAmountCap <= 0n) return undefined
  const count = ceilDiv(debitAtomic, txAmountCap)
  if (count > BigInt(capacity)) return undefined
  const amount = debitAtomic / count
  const larger = Number(debitAtomic % count)
  return Array.from({ length: Number(count) }, (_, i) => (i < larger ? amount + 1n : amount))
}

/**
 * A withdrawal of `debitAtomic` with one `proverTip` for its transaction, zero at Standard. The
 * executor's fee and the relayer's tip are taken from each message on L1. Undefined when the debit
 * has no messages, or when one of them would land nothing.
 */
export function messagePlan(
  debitAtomic: bigint,
  { txAmountCap, capacity, withdrawalFee, withdrawalRelayerTip }: MessageTerms,
  proverTip: bigint,
): MessagePlan | undefined {
  const amounts = messageAmounts(debitAtomic, txAmountCap, capacity)
  if (!amounts) return undefined
  const perMessage = withdrawalFee + withdrawalRelayerTip
  // The larger messages come first, so the first one has the most room for the tip.
  const messages = amounts.map((amountAtomic, i) => ({
    amountAtomic,
    proverTipAtomic: i === 0 ? proverTip : 0n,
  }))
  if (messages.some((m) => m.amountAtomic <= perMessage + m.proverTipAtomic)) return undefined
  return { messages, feeAtomic: BigInt(messages.length) * perMessage + proverTip }
}

/** A withdrawal of `debitAtomic` at each speed; `proverTip` is what Faster pays, where it is offered. */
export function messagePlans(
  debitAtomic: bigint,
  terms: MessageTerms,
  proverTip: bigint | undefined,
): MessagePlans | undefined {
  const standard = messagePlan(debitAtomic, terms, 0n)
  if (!standard) return undefined
  const faster = proverTip === undefined ? undefined : messagePlan(debitAtomic, terms, proverTip)
  return { standard, faster }
}

/**
 * The debit that lands `receivedAtomic` in total when each message pays `feeAtomic` out of its own
 * amount. {@link messageAmounts} splits it into as many messages as it pays fees for. Undefined when
 * the fee takes a whole message.
 */
export function debitForReceived(
  receivedAtomic: bigint,
  messageMaxAtomic: bigint,
  feeAtomic: bigint,
): bigint | undefined {
  const landsPerMessage = messageMaxAtomic - feeAtomic
  if (landsPerMessage <= 0n) return undefined
  return receivedAtomic + ceilDiv(receivedAtomic, landsPerMessage) * feeAtomic
}
