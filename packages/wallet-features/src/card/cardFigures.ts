/**
 * The three figures of the card screen (zk.money Card System, system design 5.1), as a pure Selector over values
 * that are already loaded: the Vault notes from the user's own PXE and the pending authorizations from the provider.
 *
 * - Withdrawable: the Vault's final deposited funds, less pending provider authorizations, payments that are not
 *   final and a pending independent withdrawal. Card credit is never withdrawable.
 * - Card credit: refunds and chargebacks, for card purchases only.
 * - Spendable: final free funds plus card credit, less each pending provider authorization.
 * - Arriving: deposits that are not final yet, so they count for neither.
 *
 * The Card System's co-signer has the last word on a withdrawal; this view is what the app shows.
 */

export type VaultFunds = {
  /** Token base units at the newest final L2 block. */
  finalAvailable: bigint
  /** Token base units at the PXE's latest block. */
  latestAvailable: bigint
  cardCredit: bigint
  pendingWithdrawal: bigint
}

export type PendingAuthorization = { id: string; amount: bigint }

export type CardFigures = {
  withdrawable: bigint
  cardCredit: bigint
  spendable: bigint
  pending: bigint
  arriving: bigint
}

const max0 = (v: bigint) => (v > 0n ? v : 0n)
const min = (a: bigint, b: bigint) => (a < b ? a : b)

export function cardFigures(funds: VaultFunds, pending: PendingAuthorization[]): CardFigures {
  const pendingTotal = pending.reduce((sum, p) => sum + p.amount, 0n)
  const free = min(funds.finalAvailable, funds.latestAvailable) - funds.pendingWithdrawal
  return {
    withdrawable: max0(free - pendingTotal),
    cardCredit: funds.cardCredit,
    spendable: max0(free + funds.cardCredit - pendingTotal),
    pending: pendingTotal,
    arriving: max0(funds.latestAvailable - funds.finalAvailable),
  }
}
