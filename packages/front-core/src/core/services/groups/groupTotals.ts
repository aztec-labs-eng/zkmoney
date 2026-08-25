/**
 * Running totals for a group paylink, derived from the on-chain ledgers, plus the pro-rata split a
 * close proposes. Pure — the chain-read `GroupStatus` is the only input.
 */

import { MAX_GROUP_PAYOUT_LEGS } from "@obsidion/sdk"
import type { GroupPayout, GroupStatus } from "@obsidion/core/types"

/** One roster slot's flow through the group, in the token's base units. */
export interface MemberTotals {
  memberIndex: number
  /** Contributed in. */
  in: bigint
  /** Received back out via payouts. */
  out: bigint
  /** `in - out`; negative once a member has taken out more than they put in. */
  net: bigint
}

/** A close proposal plus what it leaves behind. */
export interface GroupCloseProposal {
  payout: GroupPayout
  /**
   * What stays in the group once `payout` executes. Non-zero only when the leg cap forced a partial
   * payout, in which case `payout.close` is false and the caller repeats the flow on the refreshed
   * status until a proposal comes back with `close: true`.
   */
  residual: bigint
}

/**
 * Per-slot totals in roster order plus the group's balance. The balance is the escrow's own token
 * balance as read from chain, not a sum of the ledgers.
 */
export function groupTotals(status: GroupStatus): { perMember: MemberTotals[]; balance: bigint } {
  const perMember: MemberTotals[] = Array.from({ length: status.memberCount }, (_, i) => ({
    memberIndex: i,
    in: 0n,
    out: 0n,
    net: 0n,
  }))

  for (const c of status.contributions) {
    const slot = perMember[c.memberIndex]
    if (slot) slot.in += c.amount
  }
  for (const p of status.payouts) {
    const slot = perMember[p.memberIndex]
    if (slot) slot.out += p.amount
  }
  for (const slot of perMember) slot.net = slot.in - slot.out

  return { perMember, balance: status.balance }
}

/**
 * The default way to wind a group down: the whole balance split across net-positive members in
 * proportion to their net, floored, with the rounding remainder added to the largest net
 * contributor (lowest slot on a tie). Legs that floor to zero are dropped.
 *
 * A payout carries at most `MAX_GROUP_PAYOUT_LEGS` legs. When more members are owed than that, the
 * proposal pays the largest of them, `close` is false, and `residual` holds what is left for the
 * next round — closing there would strand it, because the close nullifier bars any later payout.
 * The amounts always sum exactly to what the proposal pays out.
 *
 * `recipients` is empty when there is nothing to distribute; the contract rejects a zero-leg
 * payout, so such a proposal is a "nothing to do" answer, not something to submit.
 */
export function proRataCloseProposal(
  status: GroupStatus,
  salt: string = randomSalt(),
): GroupCloseProposal {
  const { perMember, balance } = groupTotals(status)
  if (balance <= 0n) {
    return { payout: { recipients: [], amounts: [], salt, close: true }, residual: 0n }
  }

  const positive = perMember.filter((m) => m.net > 0n)
  if (positive.length === 0) throw new Error("group balance has no net-positive contributor")

  const totalNet = positive.reduce((sum, m) => sum + m.net, 0n)
  const shares = positive.map((m) => ({
    memberIndex: m.memberIndex,
    amount: (balance * m.net) / totalNet,
  }))
  let largest = 0
  for (let i = 1; i < positive.length; i++) {
    if (positive[i].net > positive[largest].net) largest = i
  }
  shares[largest].amount += balance - shares.reduce((sum, s) => sum + s.amount, 0n)

  const legs = shares.filter((s) => s.amount > 0n)
  const capped = legs.length > MAX_GROUP_PAYOUT_LEGS
  const paid = capped
    ? legs
        .slice()
        .sort((a, b) =>
          b.amount === a.amount ? a.memberIndex - b.memberIndex : b.amount > a.amount ? 1 : -1,
        )
        .slice(0, MAX_GROUP_PAYOUT_LEGS)
        .sort((a, b) => a.memberIndex - b.memberIndex)
    : legs

  const amounts = paid.map((s) => s.amount)
  return {
    payout: { recipients: paid.map((s) => s.memberIndex), amounts, salt, close: !capped },
    residual: balance - amounts.reduce((sum, a) => sum + a, 0n),
  }
}

/** `proRataCloseProposal`'s proposal alone, for callers that do not need the residual. */
export function proRataClose(status: GroupStatus, salt?: string): GroupPayout {
  return proRataCloseProposal(status, salt).payout
}

/** Random client salt that makes an otherwise identical repeat proposal distinct. Capped below
 * 2^253 so it always parses as a field element. */
export function randomSalt(): string {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(32))
  bytes[0] &= 0x1f
  return `0x${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`
}
