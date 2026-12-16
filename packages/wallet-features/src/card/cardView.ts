/**
 * What the card tab shows, from the last read of the Card System and the Vaults. Pure: a Selector
 * takes the overview (and the time, where it matters) and returns plain values and the codes that
 * `card.copy.ts` has words for.
 */
import type {
  ApplicationResult,
  CardSummary,
  CardTransaction,
  Decision,
  VaultSummary,
} from "@obsidion/front-core/headless"
import type { CardOverview } from "../flows/card/cardOverview"

export type CardStage = "apply" | "reviewing" | "declined" | "set-up" | "card"

/** Where the user is in getting the card: apply, wait, set up the vault and card, or use the card. */
export function cardStage(overview: CardOverview): CardStage {
  if (liveCard(overview)) return "card"
  const status = overview.application?.status
  if (status === undefined) return "apply"
  if (status === "received" || status === "pending") return "reviewing"
  if (status === "declined" || status === "refused") return "declined"
  return "set-up"
}

const LIVE: readonly string[] = ["active", "issuing", "locked"]

/** The card in use: the newest one that is neither replaced nor cancelled. */
export function liveCard(overview: Pick<CardOverview, "cards">): CardSummary | undefined {
  return overview.cards.filter((card) => LIVE.includes(card.status)).at(-1)
}

/** Cards that no longer take purchases, newest first (B-UFR-8). */
export function pastCards(overview: Pick<CardOverview, "cards">): CardSummary[] {
  return overview.cards.filter((card) => !LIVE.includes(card.status)).reverse()
}

/** The Vault of the card in use. Before a card exists, the funded Vault that is waiting for one. */
export function cardVault(overview: CardOverview): VaultSummary | undefined {
  const card = liveCard(overview)
  const byCard = card?.vault
    ? overview.vaults.find((v) => v.address.toLowerCase() === card.vault?.toLowerCase())
    : undefined
  return byCard ?? overview.vaults.at(-1)
}

export interface BalanceView {
  availableCents: number
  vaultTotalCents: number
  heldCents: number
  /** What a fast withdrawal can take. */
  withdrawableCents: number
  /** Codes for `copy.funds.reasons`. */
  reasons: string[]
  pendingDepositCents: number
}

export function balanceView(vault: VaultSummary): BalanceView {
  return {
    availableCents: vault.availableCents,
    vaultTotalCents: vault.finalBalanceCents,
    heldCents: vault.heldCents ?? 0,
    withdrawableCents: vault.withdrawableCents ?? vault.availableCents,
    reasons: [...vault.reasons],
    pendingDepositCents: (vault.pendingDeposits ?? []).reduce((sum, d) => sum + d.cents, 0),
  }
}

/** The rows of "not available yet": the held-back amounts the Card System reports, each with its reason code. */
export function heldBackRows(vault: VaultSummary): { reason: string; cents: number }[] {
  const rows: { reason: string; cents: number }[] = []
  const add = (reason: string, cents: number | undefined) => {
    if (cents && cents > 0) rows.push({ reason, cents })
  }
  add("open_purchases", vault.heldCents)
  add("payments_not_final", vault.owedCents)
  add("shortfall", vault.shortfallCents)
  add("late_charge_reserve", vault.bufferCents)
  add(
    "deposit_not_final",
    (vault.pendingDeposits ?? []).reduce((s, d) => s + d.cents, 0),
  )
  return rows
}

export type CardChip = "active" | "locked" | "setting-up" | "replaced" | "cancelled"

export function cardChip(card: CardSummary): CardChip {
  if (card.status === "replaced") return "replaced"
  if (card.status === "cancelled") return "cancelled"
  if (card.status === "issuing") return "setting-up"
  return card.locked ? "locked" : "active"
}

/** The code of why a card is locked, for `copy.card.lockReasons`. */
export function lockReason(card: CardSummary): string | undefined {
  return card.locked ? card.lockReason ?? "user" : undefined
}

export interface CapsStatus {
  perTxnCents: number
  perDayCents: number
  /** A change that is not in force yet, with the L2 time it starts. */
  pending: { perTxnCents: number; perDayCents: number; fromSeconds: number } | undefined
}

/**
 * The caps that count now, and a pending change. The Vault's own view wins over the Card System's: only
 * the user's notes write the caps (B-SFR-21).
 */
export function capsStatus(
  vault: VaultSummary,
  chain:
    | {
        caps: {
          perTxn: bigint
          perDay: bigint
          pendingPerTxn: bigint
          pendingPerDay: bigint
          pendingFrom: bigint
        }
      }
    | undefined,
  l2Seconds: number,
): CapsStatus {
  if (chain) {
    const { caps } = chain
    const due = caps.pendingFrom !== 0n && BigInt(l2Seconds) >= caps.pendingFrom
    const now = due
      ? { perTxn: caps.pendingPerTxn, perDay: caps.pendingPerDay }
      : { perTxn: caps.perTxn, perDay: caps.perDay }
    return {
      perTxnCents: Number(now.perTxn),
      perDayCents: Number(now.perDay),
      pending:
        caps.pendingFrom !== 0n && !due
          ? {
              perTxnCents: Number(caps.pendingPerTxn),
              perDayCents: Number(caps.pendingPerDay),
              fromSeconds: Number(caps.pendingFrom),
            }
          : undefined,
    }
  }
  const pending = vault.caps.pending
  return {
    perTxnCents: vault.caps.perTxn,
    perDayCents: vault.caps.perDay,
    pending: pending
      ? {
          perTxnCents: pending.perTxn,
          perDayCents: pending.perDay,
          fromSeconds: Number(pending.from),
        }
      : undefined,
  }
}

export type ExitStage =
  | { kind: "none" }
  | { kind: "waiting"; payoutAtSeconds: number; leftUnits: bigint }
  | { kind: "due"; leftUnits: bigint }
  | { kind: "done" }

/** The independent withdrawal of a Vault, from its exit note and the L2 clock. */
export function exitStage(
  exit: { requested: bigint; paidOut: bigint; payoutAt: bigint } | undefined,
  l2Seconds: number,
): ExitStage {
  if (!exit || exit.requested === 0n) return { kind: "none" }
  const left = exit.requested - exit.paidOut
  if (left <= 0n) return { kind: "done" }
  return BigInt(l2Seconds) >= exit.payoutAt
    ? { kind: "due", leftUnits: left }
    : { kind: "waiting", payoutAtSeconds: Number(exit.payoutAt), leftUnits: left }
}

// ── Transactions ─────────────────────────────────────────────────────────────

export interface TimelineRow {
  id: string
  /** `pending`, `completed`, `refund`, `declined`, `reversed` or `expired`: a key of `copy.status`. */
  status: string
  title: string
  /** Unix seconds of the authorization. */
  atSeconds: number
  /** Signed cents: a purchase is negative, a refund positive. A declined row keeps its amount, struck out. */
  cents: number
  /** A decline's code, for `copy.declines`. */
  declineCode?: string
  shortfallCents: number
}

const seconds = (time: number | string): number =>
  typeof time === "number" ? time : Math.floor(new Date(time).getTime() / 1000)

function amountOf(tx: CardTransaction): number {
  if (tx.status === "refund") return tx.creditedCents
  if (tx.status === "completed") return -(tx.capturedCents - tx.creditedCents)
  return -tx.cents
}

/**
 * One list for the card: the purchases and refunds the ledger holds, and the declines that no purchase
 * row shows. Newest first. A decline with a reason belongs to the purchase it names, when there is one.
 */
export function timeline(
  transactions: readonly CardTransaction[],
  decisions: readonly Decision[],
): TimelineRow[] {
  const byTxn = new Map(decisions.filter((d) => d.txn).map((d) => [d.txn as string, d]))
  const rows: TimelineRow[] = transactions.map((tx) => ({
    id: tx.id,
    status: tx.status,
    title: tx.merchant ?? "Card purchase",
    atSeconds: seconds(tx.authTime),
    cents: amountOf(tx),
    declineCode: tx.status === "declined" ? byTxn.get(tx.id)?.reason : undefined,
    shortfallCents: tx.shortfallCents,
  }))
  const shown = new Set(transactions.map((t) => t.id))
  for (const d of decisions) {
    if (d.approved || (d.txn && shown.has(d.txn))) continue
    rows.push({
      id: d.request_id,
      status: "declined",
      title: "Declined purchase",
      atSeconds: seconds(d.decided_at),
      cents: -Number(d.amount),
      declineCode: d.reason,
      shortfallCents: 0,
    })
  }
  return rows.sort((a, b) => b.atSeconds - a.atSeconds)
}

// ── Amounts ──────────────────────────────────────────────────────────────────

/** `12.5` or `1,284.50` as cents, or undefined when it is not an amount with at most two decimals. */
export function usdToCents(text: string): bigint | undefined {
  const clean = text.replace(/[,\s]/g, "")
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(clean)
  if (!match) return undefined
  return BigInt(match[1]!) * 100n + BigInt((match[2] ?? "").padEnd(2, "0") || "0")
}

export const centsToUnits = (cents: bigint, unitsPerCent: bigint): bigint => cents * unitsPerCent

export function unitsToCents(units: bigint, unitsPerCent: bigint): bigint {
  return units / unitsPerCent
}

/** Words for an application's state. */
export function applicationState(
  application: ApplicationResult | undefined,
): "none" | "reviewing" | "approved" | "declined" {
  const status = application?.status
  if (status === undefined) return "none"
  if (status === "received" || status === "pending") return "reviewing"
  if (status === "declined" || status === "refused") return "declined"
  return "approved"
}

export type ControlStatus =
  | { kind: "yours" }
  | { kind: "pending"; fromSeconds: number; mine: boolean }
  | { kind: "other" }
  | { kind: "unknown" }

/**
 * Who controls a Vault now, from its controller note and the L2 clock. A change to this account is pending
 * until the user-change delay passes: the old controller stays current until then (B-C-4).
 */
export function controlStatus(
  controller: { current: string; pending: string; pendingFrom: bigint } | undefined,
  account: string,
  l2Seconds: number,
): ControlStatus {
  if (!controller) return { kind: "unknown" }
  const same = (a: string) => a.toLowerCase() === account.toLowerCase()
  const due = controller.pendingFrom !== 0n && BigInt(l2Seconds) >= controller.pendingFrom
  const effective = due ? controller.pending : controller.current
  if (controller.pendingFrom !== 0n && !due) {
    return {
      kind: "pending",
      fromSeconds: Number(controller.pendingFrom),
      mine: same(controller.pending),
    }
  }
  return same(effective) ? { kind: "yours" } : { kind: "other" }
}
