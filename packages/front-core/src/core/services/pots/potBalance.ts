/**
 * A pot's balance and each member's share, computed from what is on chain, so an add shows as soon as
 * it is seen. The on-chain credit matters only to the contract; a run counts uncounted adds itself.
 */

/** A saving pot's arrival the pot has not credited yet. */
export interface PotBalanceArrival {
  memberIndex: number
  amount: bigint
  /** Parked to the pot, so it is in `held` and a run can move it. */
  parked: boolean
}

export interface PotBalanceInput {
  /** Each slot's on-chain claim, roster order. */
  slots: bigint[]
  /** The pot's token balance. */
  held: bigint
  ended: boolean
  /** Saving pot: the scan less what the arrival nullifiers mark credited. */
  arrivals: PotBalanceArrival[]
  /** Saving pot: the credits on chain, each naming the member and amount of the arrival it took. */
  credited?: readonly { memberIndex: number; amount: bigint }[]
  /** DAI pot: each member's claimed L1 adds, which sit in `held` outside any slot. */
  byAddress: bigint[]
  /** DAI pot: each member's L1 adds not claimed yet. */
  inFlight: bigint[]
}

export interface PotBalance {
  total: bigint
  /** What each member put in and still has in the pot. */
  perMember: bigint[]
  /** The part of `perMember` no slot holds yet. */
  uncounted: bigint[]
  /** What a run can move now. */
  spendable: bigint
  /** What no member accounts for: a plain transfer to the pot. */
  unattributed: bigint
  /** Adds that came in after the pot ended. Only a payout or refund tap moves them. */
  late: bigint
}

const sum = (values: bigint[]) => values.reduce((a, b) => a + b, 0n)

export function potBalance(input: PotBalanceInput): PotBalance {
  const at = (values: bigint[], i: number) => values[i] ?? 0n
  // A run credits arrivals before the scan that listed them next runs: one a credit matches is in its
  // slot already. A saving pot's adds price at the share price of their block, so two rarely match.
  const unmatched = [...(input.credited ?? [])]
  const arrivals = input.arrivals.filter((a) => {
    const i = unmatched.findIndex((c) => c.memberIndex === a.memberIndex && c.amount === a.amount)
    if (i < 0) return true
    unmatched.splice(i, 1)
    return false
  })
  const arrivalsOf = (i: number, parked?: boolean) =>
    sum(
      arrivals
        .filter((a) => a.memberIndex === i && (parked === undefined || a.parked === parked))
        .map((a) => a.amount),
    )
  const uncounted = input.slots.map(
    (_, i) => arrivalsOf(i) + at(input.byAddress, i) + at(input.inFlight, i),
  )
  const perMember = input.slots.map((slot, i) => slot + uncounted[i]!)
  const parked = sum(arrivals.filter((a) => a.parked).map((a) => a.amount))
  const unparked = sum(arrivals.filter((a) => !a.parked).map((a) => a.amount))
  const unattributed = input.held - sum(input.slots) - parked - sum(input.byAddress)
  return {
    total: input.held + unparked + sum(input.inFlight),
    perMember,
    uncounted,
    spendable: input.held,
    unattributed: unattributed > 0n ? unattributed : 0n,
    late: input.ended ? sum(uncounted) : 0n,
  }
}
