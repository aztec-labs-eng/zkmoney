/** What the Card screen shows: which screen, the transaction rows, a transaction's details and the vault figures. */
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import type {
  Card,
  CardApplicationStatus,
  CardTransactionDetails,
  CardTransactionRow,
  CardTransactionState,
  CardVaultState,
  QueryState,
  WaitlistRegion,
} from "@obsidion/front-core/headless"
import { formatDateLabel, formatTimeLabel } from "../dateLabels"
import { fmt } from "../fmt"
import { usdAtomicFloor } from "../format"
import copy from "./card.copy"

/** The screen the Card route shows, from the reads that gate it. */
export type CardScreen =
  | { kind: "loading" }
  /** A gating read failed: the screen shows the failure, never an empty state. */
  | { kind: "failed"; error: unknown }
  | { kind: "apply" }
  | { kind: "pending" }
  | { kind: "declined" }
  /** Approved, with no card yet (`card` absent) or a card whose vault is not set up. */
  | { kind: "setup"; card?: Card }
  /** Approved, and every card is cancelled. */
  | { kind: "cancelled"; card: Card }
  | { kind: "card"; card: Card }

/** The card that works now: the newest card that is not cancelled. */
export function currentCard(cards: readonly Card[]): Card | undefined {
  return [...cards].reverse().find((card) => card.status !== "cancelled")
}

/** A ready value, or the reason the screen cannot show yet. */
function settled<T>(state: QueryState<T>): T | CardScreen {
  if (state.status === "ready") return state.value
  return state.status === "failed" ? { kind: "failed", error: state.error } : { kind: "loading" }
}

const isScreen = (value: unknown): value is CardScreen =>
  typeof value === "object" && value !== null && "kind" in value

/**
 * The Card route's screen. `vault` is the read of the current card's vault, and the screen reads it
 * only once `cards` names that card.
 */
export function selectCardScreen(
  application: QueryState<CardApplicationStatus>,
  cards: QueryState<readonly Card[]>,
  vault: QueryState<CardVaultState>,
): CardScreen {
  const status = settled(application)
  if (isScreen(status)) return status
  if (status === "none") return { kind: "apply" }
  if (status !== "approved") return { kind: status }
  const list = settled(cards)
  if (isScreen(list)) return list
  // The cards Query never polls: after a failed refresh, its value may show a lock or a status
  // that is no longer true.
  if (cards.error !== undefined) return { kind: "failed", error: cards.error }
  const card = currentCard(list)
  if (!card) {
    const last = list.at(-1)
    return last ? { kind: "cancelled", card: last } : { kind: "setup" }
  }
  const held = settled(vault)
  if (isScreen(held)) return held
  return held.set ? { kind: "card", card } : { kind: "setup", card }
}

/** A provider amount for display: `$1,234.50` for USD, `1,234.50 MXN` otherwise. Never through a float. */
export function cardAmount(amount: string, currency: string, sign: "" | "+" | "−" = ""): string {
  const [whole = "0", fraction = ""] = amount.replace(/^-/, "").split(".")
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",")
  const figure = `${grouped}.${fraction.padEnd(2, "0")}`
  return currency === "USD" ? `${sign}$${figure}` : `${sign}${figure} ${currency}`
}

/** A refund puts funds back on the card; every other row takes them. */
const isCredit = (row: CardTransactionRow) => row.state === "refunded"

/** One card transaction as a row shows it. */
export interface CardRowView {
  transactionId: string
  merchant: string
  /** The statement description, when the provider sends one. */
  description?: string
  /** The day of the purchase, as the activity rows name it. */
  date: string
  amount: string
  credit: boolean
  /** The status words under the amount; none for a settled purchase. */
  status?: (typeof copy.status)[Exclude<CardTransactionState, "settled">]
}

export function cardRowView(row: CardTransactionRow, now: number): CardRowView {
  const credit = isCredit(row)
  return {
    transactionId: row.transactionId,
    merchant: row.merchantName ?? copy.detail.sale,
    ...(row.description !== undefined && { description: row.description }),
    date: formatDateLabel(Date.parse(row.date), now),
    amount: cardAmount(row.amount, row.currency, credit ? "+" : "−"),
    credit,
    status: row.state === "settled" ? undefined : copy.status[row.state],
  }
}

/** The rows of the card view: the pending ones first, as they count toward the held balance. */
export function selectCardRows(
  rows: readonly CardTransactionRow[],
  now: number,
): { pending: CardRowView[]; settled: CardRowView[] } {
  return {
    pending: rows.filter((r) => r.state === "pending").map((r) => cardRowView(r, now)),
    settled: rows.filter((r) => r.state !== "pending").map((r) => cardRowView(r, now)),
  }
}

/** The merchant fields the details name; the rest show under the provider's own names. */
const MERCHANT_LABELS: Readonly<Record<string, string>> = {
  reference: copy.detail.reference,
  order: copy.detail.order,
  address: copy.detail.merchant,
  phone: copy.detail.phone,
}

/** A field of the details: what it is and its value. */
export type DetailRow = readonly [label: string, value: string]

/** A transaction's details: the purchase, then what only a settled transaction has. */
export interface CardDetailView {
  row: CardRowView
  description?: string
  pending: boolean
  purchase: DetailRow[]
  settlement: DetailRow[]
}

const when = (iso: string, now: number) => {
  const at = Date.parse(iso)
  return `${formatDateLabel(at, now)}, ${formatTimeLabel(at)}`
}

export function selectCardDetail(
  details: CardTransactionDetails,
  card: Card,
  now: number,
): CardDetailView {
  const { description } = details
  const merchant = details.merchant ?? {}
  const purchase: (DetailRow | undefined)[] = [
    [copy.detail.type, isCredit(details) ? copy.detail.refund : copy.detail.sale],
    [copy.detail.date, when(details.date, now)],
    description === undefined ? undefined : [copy.detail.description, description],
    details.merchantCategory === undefined
      ? undefined
      : [copy.detail.merchantType, details.merchantCategory],
    details.method === undefined ? undefined : [copy.detail.method, details.method],
    [copy.detail.card, fmt(copy.cardLast4, { last4: card.last4 })],
  ]
  const settlement: DetailRow[] =
    details.settledAt === undefined
      ? []
      : [
          [copy.detail.settled, formatDateLabel(Date.parse(details.settledAt), now)],
          ...Object.entries(merchant).map(
            ([name, value]): DetailRow => [MERCHANT_LABELS[name] ?? name, value],
          ),
        ]
  return {
    row: cardRowView(details, now),
    description,
    pending: details.state === "pending",
    purchase: purchase.filter((r): r is DetailRow => r !== undefined),
    settlement,
  }
}

/**
 * A vault's figures in dollars, the cents dropped as the Savings figures drop them. `available` is what
 * the card can spend: the withdrawable funds and the card credit of refunds.
 */
export function vaultFigures(vault: { available: bigint; held: bigint; cardCredit?: bigint }) {
  const usd = (atomic: bigint) => usdAtomicFloor(atomic, DEFAULT_DECIMALS)
  const credit = vault.cardCredit ?? 0n
  return {
    available: usd(vault.available + credit),
    held: usd(vault.held),
    total: usd(vault.available + credit + vault.held),
    credit: usd(credit),
  }
}

/** What a cancelled card's vault shows while the person moves its funds out. */
export type OldVaultView =
  | { kind: "loading" }
  /** The first read failed: the funds are unknown, never zero. */
  | { kind: "failed"; error: unknown }
  /** No funds are left, available or held. */
  | { kind: "empty" }
  | { kind: "funds"; available: bigint; held: bigint }

/** A cancelled card's vault, from its read. Held funds keep it on show until they settle. */
export function oldVaultView(state: QueryState<CardVaultState>): OldVaultView {
  if (state.status === "pending") return { kind: "loading" }
  if (state.status === "failed") return { kind: "failed", error: state.error }
  const vault = state.value
  if (!vault.set || (vault.available === 0n && vault.held === 0n)) return { kind: "empty" }
  return { kind: "funds", available: vault.available, held: vault.held }
}

/** The countries of each waitlist region but OTHER, ISO 3166-1 alpha-2. */
const REGION_COUNTRIES: Readonly<Record<Exclude<WaitlistRegion, "OTHER">, readonly string[]>> = {
  US: ["US"],
  UK: ["GB"],
  EU: [
    "AT",
    "BE",
    "BG",
    "CY",
    "CZ",
    "DE",
    "DK",
    "EE",
    "ES",
    "FI",
    "FR",
    "GR",
    "HR",
    "HU",
    "IE",
    "IT",
    "LT",
    "LU",
    "LV",
    "MT",
    "NL",
    "PL",
    "PT",
    "RO",
    "SE",
    "SI",
    "SK",
  ],
  LATAM: [
    "AR",
    "BO",
    "BR",
    "CL",
    "CO",
    "CR",
    "CU",
    "DO",
    "EC",
    "GT",
    "HN",
    "MX",
    "NI",
    "PA",
    "PE",
    "PR",
    "PY",
    "SV",
    "UY",
    "VE",
  ],
}

/** The waitlist region a country of residence falls in, which the form picks first. */
export function waitlistRegionOf(country: string): WaitlistRegion {
  const found = Object.entries(REGION_COUNTRIES).find(([, countries]) =>
    countries.includes(country),
  )
  return (found?.[0] as WaitlistRegion | undefined) ?? "OTHER"
}
