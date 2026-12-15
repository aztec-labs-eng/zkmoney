// Maps the user API's overview to the figures that the card screens show. All amounts are USD cents, as bigint.
import type {
  CardApplication,
  CardOverview,
  CardRecord,
  DeclineReason,
  HoldReason,
  OverviewTransaction,
  OverviewVault,
  TransactionMerchant,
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

/** `EXIT_DELAY` of the Vault contract: an independent withdrawal pays out this long after its recorded time. */
export const EXIT_DELAY_SECONDS = 25 * 3600

/**
 * The figures of the Vault. The overview gives no whole-balance figure, so `balance` is what the card can spend
 * plus the open purchases that still back approvals. It gives no hold list either: open purchases are the one hold
 * that it shows.
 */
export function summaryOf(vault: OverviewVault, nowSeconds: number): CardSummary {
  const reserved = cents(vault.pendingPurchases)
  const appliesAt = seconds(vault.caps.appliesAt)
  const pendingCaps = appliesAt > nowSeconds
  const exitAmount = cents(vault.exit.amount)
  const deposits = cents(vault.depositsPending)
  return {
    availableFunds: cents(vault.withdrawable),
    totalSpendable: cents(vault.spendable),
    pendingPurchases: reserved + cents(vault.owed),
    cardCredit: cents(vault.cardCredit),
    shortfall: cents(vault.shortfall),
    balance: cents(vault.spendable) + reserved,
    holds: reserved > 0n ? [{ reason: "open_purchase", amount: reserved }] : [],
    pendingDeposits: deposits > 0n ? [{ amount: deposits, availableAt: 0 }] : [],
    caps: pendingCaps
      ? {
          perTx: cents(vault.caps.oldPerTxn),
          perDay: cents(vault.caps.oldPerDay),
          pending: {
            perTx: cents(vault.caps.perTxn),
            perDay: cents(vault.caps.perDay),
            appliesAt,
          },
        }
      : { perTx: cents(vault.caps.perTxn), perDay: cents(vault.caps.perDay) },
    ...(exitAmount > 0n
      ? {
          exit: {
            amount: exitAmount,
            payoutAt: seconds(vault.exit.recordedAt) + EXIT_DELAY_SECONDS,
          },
        }
      : {}),
  }
}

export type TransactionRow = {
  id: string
  cardId: string
  status: TxnStatus
  amount: bigint
  merchant: TransactionMerchant
  authorizedAt: number
  /** The Card System gives no foreign-currency figures yet. */
  localAmount?: string
  localCurrency?: string
  fxFee?: bigint
  declineReason?: DeclineReason
}

/** The application, as the card flow reads it. A request that the provider has not decided is pending. */
export function applicationOf(wire: string | null): CardApplication | undefined {
  if (wire === null) return undefined
  return { status: wire === "approved" || wire === "declined" ? wire : "pending" }
}

/** The card rows of the overview, oldest first. A closed card is replaced by the card issued after it. */
export function cardRecordsOf(overview: CardOverview): CardRecord[] {
  return overview.cards.map((card, index) => ({
    cardId: card.provider_card_id,
    status: card.status,
    last4: card.provider_card_id.slice(-4),
    userLocked: card.user_locked,
    providerLocked: card.provider_locked,
    systemLocked: card.system_locked,
    vault: card.vault_id !== null ? (overview.vault?.address ?? null) : null,
    vaultPending: card.vault_id === null && card.pending_vault_id !== null,
    replacedBy:
      card.status === "closed" ? (overview.cards[index + 1]?.provider_card_id ?? null) : null,
  }))
}

const txnStatusOf = (txn: OverviewTransaction): TxnStatus => {
  if (!txn.final) return "pending"
  if (cents(txn.captured) < 0n || (cents(txn.captured) === 0n && cents(txn.credited) > 0n)) return "refunded"
  return cents(txn.captured) > 0n ? "settled" : "reversed"
}

/** Card transactions and declines, newest first. */
export function transactionRows(overview: CardOverview, cardId: string): TransactionRow[] {
  const txns: TransactionRow[] = (overview.transactions ?? []).map((txn) => ({
    id: txn.provider_txn_id,
    cardId,
    status: txnStatusOf(txn),
    amount: cents(txn.captured) !== 0n ? cents(txn.captured) : cents(txn.approved),
    merchant: { name: txn.merchant ?? "Card purchase", category: txn.mcc ?? "" },
    authorizedAt: seconds(txn.authorized_at),
  }))
  const declines: TransactionRow[] = (overview.declines ?? []).map((decline, index) => ({
    id: `decline-${decline.decided_at}-${index}`,
    cardId,
    status: "declined",
    amount: cents(decline.amount),
    merchant: { name: "Declined purchase", category: "" },
    authorizedAt: seconds(decline.decided_at),
    declineReason: decline.reason,
  }))
  return [...txns, ...declines].sort((a, b) => b.authorizedAt - a.authorizedAt)
}

/** Whether the withdrawable amount is below the balance, and so some funds are held. */
export const hasHolds = (summary: CardSummary): boolean => summary.holds.length > 0
