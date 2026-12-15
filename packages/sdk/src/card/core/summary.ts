// Maps the Ledger API summary to the figures that the card screens show. All amounts are USD cents, as bigint.
import type {
  CardTransaction,
  DeclineReason,
  HoldReason,
  LedgerSummary,
  TxnStatus,
} from "./types.js"

export type CardSummary = {
  /** What the user can withdraw now. */
  availableFunds: bigint
  /** What the card can spend now. */
  totalSpendable: bigint
  /** Open purchases and cleared spend that the Vault has not paid yet. */
  pendingPurchases: bigint
  cardCredit: bigint
  shortfall: bigint
  /** The whole Vault balance, holds included. */
  balance: bigint
  holds: { reason: HoldReason; amount: bigint }[]
  pendingDeposits: { amount: bigint; availableAt: number }[]
  caps: {
    perTx: bigint
    perDay: bigint
    pending?: { perTx: bigint; perDay: bigint; appliesAt: number }
  }
  /** An independent withdrawal that waits for its delay. */
  exit?: { amount: bigint; payoutAt: number }
}

const cents = (value: string) => BigInt(value)
const seconds = (value: string | number) => Number(value)

export function summaryOf(wire: LedgerSummary): CardSummary {
  return {
    availableFunds: cents(wire.withdrawable),
    totalSpendable: cents(wire.spendable),
    pendingPurchases: cents(wire.reserved) + cents(wire.owed),
    cardCredit: cents(wire.credit),
    shortfall: cents(wire.shortfall),
    balance: cents(wire.balance),
    holds: wire.holds.map((hold) => ({ reason: hold.reason, amount: cents(hold.amount) })),
    pendingDeposits: wire.pendingDeposits.map((deposit) => ({
      amount: cents(deposit.amount),
      availableAt: seconds(deposit.availableAt),
    })),
    caps: {
      perTx: cents(wire.caps.perTx),
      perDay: cents(wire.caps.perDay),
      ...(wire.caps.pending
        ? {
            pending: {
              perTx: cents(wire.caps.pending.perTx),
              perDay: cents(wire.caps.pending.perDay),
              appliesAt: seconds(wire.caps.pending.appliesAt),
            },
          }
        : {}),
    },
    ...(wire.exit
      ? { exit: { amount: cents(wire.exit.amount), payoutAt: seconds(wire.exit.payoutAt) } }
      : {}),
  }
}

export type TransactionRow = {
  id: string
  cardId: string
  status: TxnStatus
  amount: bigint
  merchant: CardTransaction["merchant"]
  authorizedAt: number
  localAmount?: string
  localCurrency?: string
  fxFee?: bigint
  declineReason?: DeclineReason
}

/** Newest first. */
export function transactionRows(wire: readonly CardTransaction[]): TransactionRow[] {
  return wire
    .map((txn) => ({
      id: txn.txnId,
      cardId: txn.cardId,
      status: txn.status,
      amount: cents(txn.amount),
      merchant: txn.merchant,
      authorizedAt: seconds(txn.authorizedAt),
      ...(txn.localAmount !== undefined ? { localAmount: txn.localAmount } : {}),
      ...(txn.localCurrency !== undefined ? { localCurrency: txn.localCurrency } : {}),
      ...(txn.fxFee !== undefined ? { fxFee: cents(txn.fxFee) } : {}),
      ...(txn.declineReason !== undefined ? { declineReason: txn.declineReason } : {}),
    }))
    .sort((a, b) => b.authorizedAt - a.authorizedAt)
}

/** Whether the withdrawable amount is below the balance, and so some funds are held. */
export const hasHolds = (summary: CardSummary): boolean => summary.holds.length > 0
