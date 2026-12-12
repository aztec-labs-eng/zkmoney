/**
 * The Selectors of the Card tab: what each screen shows of the card overview. They are pure and read values that are
 * already loaded. Amounts are whole cents, as strings, until a view formats them.
 */
import type { CardOverview, CardView, DeclineRow } from "@obsidion/front-core/headless"

/** The card the tab shows: the newest one that is not cancelled. */
export function selectCard(overview: CardOverview | undefined): CardView | undefined {
  return overview?.cards.filter((c) => c.status !== "cancelled").at(-1)
}

export type CardStage =
  /** No application yet. */
  | "apply"
  /** The application waits for the provider. */
  | "applying"
  | "refused"
  /** Approved, and the card or its Vault is not set up. */
  | "setup"
  | "active"
  | "locked"

export function selectStage(overview: CardOverview | undefined): CardStage {
  const status = overview?.application?.status
  if (status === undefined) return "apply"
  if (status === "rejected") return "refused"
  if (status !== "approved") return "applying"
  const card = selectCard(overview)
  if (!card || card.status === "issue_pending" || !overview?.vault) return "setup"
  return card.locked || card.status === "locked" ? "locked" : "active"
}

export interface HeldView {
  txnId: string
  cents: bigint
  merchant: string | null
}

export interface FundsView {
  availableCents: bigint
  creditCents: bigint
  spendPowerCents: bigint
  /** What open purchases hold back. */
  heldCents: bigint
  /** Each open purchase and what it holds back: why funds are held. */
  held: HeldView[]
  /** Charges that the Vault could not pay yet. */
  unpaidCents: bigint
}

const positive = (n: bigint) => (n > 0n ? n : 0n)

export function selectFunds(overview: CardOverview | undefined): FundsView {
  const vault = overview?.vault
  const merchants = new Map(
    (overview?.transactions ?? []).map((t) => [t.provider_txn_id, t.merchant]),
  )
  return {
    availableCents: BigInt(vault?.available ?? "0"),
    creditCents: BigInt(vault?.cardCredit ?? "0"),
    spendPowerCents: BigInt(vault?.spendPower ?? "0"),
    heldCents: BigInt(vault?.heldForOpenPurchases ?? "0"),
    held: (overview?.holds ?? []).map((h) => ({
      txnId: h.provider_txn_id,
      cents: positive(BigInt(h.reserved) - BigInt(h.cleared)),
      merchant: merchants.get(h.provider_txn_id) ?? null,
    })),
    unpaidCents: BigInt(overview?.shortfall.unpaid ?? "0"),
  }
}

export interface HistoryRow {
  id: string
  merchant: string | null
  status: string
  /** The cleared amount, or the authorized one while nothing has cleared. */
  cents: bigint
  at: string
}

/** The transactions, newest first. */
export function selectHistory(overview: CardOverview | undefined): HistoryRow[] {
  return (overview?.transactions ?? [])
    .map((t) => ({
      id: t.provider_txn_id,
      merchant: t.merchant,
      status: t.status,
      cents: BigInt(t.cleared_amount) > 0n ? BigInt(t.cleared_amount) : BigInt(t.authorized_amount),
      at: t.authorized_at,
    }))
    .sort((a, b) => b.at.localeCompare(a.at))
}

/** The declines, newest first, each with the Card API's words for its reason. */
export function selectDeclines(overview: CardOverview | undefined): DeclineRow[] {
  return [...(overview?.declines ?? [])].sort((a, b) => b.at.localeCompare(a.at))
}
