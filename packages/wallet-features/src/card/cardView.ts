/**
 * The Selectors of the Card tab: what each screen shows of the card overview. They are pure and read values that are
 * already loaded. Amounts are whole cents, as strings, until a view formats them.
 */
import type {
  CardOverview,
  CardTransaction,
  CardView,
  HeldAmount,
} from "@obsidion/front-core/headless"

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
  const status = overview?.application?.status ?? "none"
  if (status === "refused") return "refused"
  if (status === "pending") return "applying"
  const card = selectCard(overview)
  if (status === "none" && !card) return "apply"
  if (!card || card.status === "issue_pending" || !overview?.vault) return "setup"
  return card.status === "locked" ? "locked" : "active"
}

export interface FundsView {
  availableCents: bigint
  creditCents: bigint
  held: HeldAmount[]
  heldCents: bigint
}

export function selectFunds(overview: CardOverview | undefined): FundsView {
  const vault = overview?.vault
  const held = vault?.holds ?? []
  return {
    availableCents: BigInt(vault?.availableCents ?? "0"),
    creditCents: BigInt(vault?.creditCents ?? "0"),
    held,
    heldCents: held.reduce((sum, h) => sum + BigInt(h.cents), 0n),
  }
}

/** The history, newest first. */
export function selectHistory(overview: CardOverview | undefined): CardTransaction[] {
  return [...(overview?.transactions ?? [])].sort((a, b) => b.at.localeCompare(a.at))
}

/** The reasons that the Authorizer gives, as a screen words them. A reason that is not here shows as it is. */
export const DECLINE_REASONS: Readonly<Record<string, keyof DeclineWords>> = {
  card_unknown: "cardUnknown",
  card_locked: "cardLocked",
  card_not_active: "cardLocked",
  cardholder_banned: "blocked",
  provider_flagged: "blocked",
  unpaid_shortfall: "shortfall",
  vault_change_pending: "changePending",
  over_cap: "overCap",
  over_program_ceiling: "overCap",
  insufficient_funds: "insufficientFunds",
}

export interface DeclineWords {
  cardUnknown: string
  cardLocked: string
  blocked: string
  shortfall: string
  changePending: string
  overCap: string
  insufficientFunds: string
}

export function declineText(reason: string | undefined, words: DeclineWords): string | undefined {
  if (reason === undefined) return undefined
  const key = DECLINE_REASONS[reason]
  return key ? words[key] : reason
}
