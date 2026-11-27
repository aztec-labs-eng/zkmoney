/**
 * The moves the pay's one approval authorizes ahead. The pay's signature covers up to
 * `INTENTS_PER_SIGNATURE` intents, its own burn first; each further signature covers as many more.
 * Every send is planned now over the balances the pay leaves, so its amount, and with its nonce its
 * intent, is fixed before the user approves. A send the plan does not cover is planned again once
 * the backup is confirmed and asks for its own approval.
 */
import type { SpendShape } from "@obsidion/sdk"
import { planMove, spentShape, unreadDeposits, withNotes } from "./planMove"

/** Mirrors the account's `INTENT_HASHES_LEN`: the intents one signature authorizes. */
export const INTENTS_PER_SIGNATURE = 4

/** A balance the move takes, as the one-key account holds it before the pay. */
export interface PreauthHolding {
  token: string
  shape: SpendShape
  /** The most one transfer of the token moves. */
  cap: bigint
}

/** An open paylink the move takes back, refunding `amount` of `token` to the one-key account. */
export interface PreauthLink {
  link: string
  token: string
  amount: bigint
}

/** One send the pay's approval covers: a paylink's refund, or a transfer to the two-key account. */
export type PlannedSend = { link: string } | { token: string; amount: bigint }

/**
 * The transfers that empty the one-key account's holdings after the pay of `pay.amount` in
 * `pay.token`: every holding cut into chunks over what the pay and the refunds leave. Counting the
 * moves a pay authorizes off this list keeps the count to what signing plans.
 */
export function preauthorizedTransfers(input: {
  pay: { token: string; amount: bigint }
  holdings: readonly PreauthHolding[]
  refunds: readonly Pick<PreauthLink, "token" | "amount">[]
}): { token: string; amount: bigint }[] {
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
  return input.holdings.flatMap(({ token, shape, cap }) => {
    const paid = same(token, input.pay.token) ? spentShape(shape, input.pay.amount) : shape
    const refunds = input.refunds.filter((l) => same(l.token, token)).map((l) => l.amount)
    const left = withNotes(paid, refunds)
    if (left.balance === 0n) return []
    return planMove(left, cap, unreadDeposits(left)).chunks.map(({ amount }) => ({ token, amount }))
  })
}

/**
 * The sends that empty the one-key account after the pay of `pay.amount` in `pay.token`: each
 * link's refund, then the transfers `preauthorizedTransfers` plans.
 */
export function planPreauthorizedMoves(input: {
  pay: { token: string; amount: bigint }
  holdings: readonly PreauthHolding[]
  links: readonly PreauthLink[]
}): PlannedSend[] {
  const transfers = preauthorizedTransfers({ ...input, refunds: input.links })
  return [...input.links.map(({ link }) => ({ link })), ...transfers]
}

/** The signature that covers the send at `index`: the pay's holds the first sends beside its own. */
export function signatureOf(index: number): number {
  const first = INTENTS_PER_SIGNATURE - 1
  return index < first ? 0 : 1 + Math.floor((index - first) / INTENTS_PER_SIGNATURE)
}

/** The approvals paying takes when it also covers `sends` moves. */
export function payApprovals(sends: number): number {
  return signatureOf(sends - 1) + 1
}
