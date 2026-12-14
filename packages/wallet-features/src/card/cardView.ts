import type { Application, CardInfo, HistoryItem, HeldFunds, VaultView } from "@obsidion/card/types"
import copy from "./card.copy"
import { declineWords } from "./declineReason"
import { fmt } from "../fmt"
import { formatDateLabel, formatTimeLabel } from "../dateLabels"
import { usdAtomicFloor } from "../format"

/** What the Card tab shows first. */
export type CardStage = "eligibility" | "pending" | "declined" | "setup" | "card" | "replacing"

/**
 * The stage from the card-api's answers. No application is the start. A decision of "declined" is
 * final. An approved application with no registered card still needs its setup.
 */
export function cardStage(
  application: Application | undefined,
  cards: readonly CardInfo[] | undefined,
): CardStage {
  if (!application) return "eligibility"
  if (application.status === "declined") return "declined"
  if (application.status === "received" || application.status === "pending") return "pending"
  const live = activeCard(cards)
  if (!live) return "setup"
  return live.registered ? "card" : "setup"
}

/** The newest card that is not cancelled. */
export function activeCard(cards: readonly CardInfo[] | undefined): CardInfo | undefined {
  return [...(cards ?? [])].reverse().find((c) => c.status !== "cancelled" && c.status !== "closed")
}

/** The cancelled and replaced cards, newest first. */
export function pastCards(cards: readonly CardInfo[] | undefined): CardInfo[] {
  return [...(cards ?? [])]
    .reverse()
    .filter((c) => c.status === "cancelled" || c.status === "closed")
}

export type LockState =
  | { kind: "open" }
  | { kind: "locked"; byUser: boolean; liftable: boolean }
  | { kind: "provider"; liftable: false }
  | { kind: "exit"; liftable: false }

/** Whether the card takes new purchases, and who can lift a lock. */
export function lockState(card: CardInfo): LockState {
  if (card.providerLocked) return { kind: "provider", liftable: false }
  if (card.exitLock) return { kind: "exit", liftable: false }
  if (card.locked) return { kind: "locked", byUser: true, liftable: true }
  return { kind: "open" }
}

export interface FundsView {
  available: string
  held: string | undefined
  vaultTotal: string
  credit: string | undefined
  shortfall: string | undefined
}

/** The figures under the card, from the Vault view. `decimals` is the token's. */
export function fundsView(vault: VaultView, decimals: number): FundsView {
  const held = BigInt(vault.reserved)
  const credit = BigInt(vault.credit)
  const shortfall = BigInt(vault.shortfall)
  return {
    available: usdAtomicFloor(BigInt(vault.available), decimals),
    held: held > 0n ? usdAtomicFloor(held, decimals) : undefined,
    vaultTotal: usdAtomicFloor(BigInt(vault.finalBalance), decimals),
    credit: credit > 0n ? usdAtomicFloor(credit, decimals) : undefined,
    shortfall: shortfall > 0n ? usdAtomicFloor(shortfall, decimals) : undefined,
  }
}

/** The lines under "Funds on their way": each deposit and when it can be spent. */
export function pendingDepositLines(vault: VaultView, decimals: number): string[] {
  return vault.pendingDeposits.map((d) =>
    fmt(copy.pending.row, {
      amount: usdAtomicFloor(BigInt(d.amount), decimals),
      time: formatTimeLabel(d.availableAt * 1000),
    }),
  )
}

const HELD_REASONS: Readonly<Record<string, keyof typeof copy.held.reasons>> = {
  reserve: "reserve",
  open_purchase: "reserve",
  purchase: "reserve",
  unsettled: "unsettled",
  not_final: "unsettled",
  payment_not_final: "unsettled",
  withdrawal: "withdrawal",
  withdrawal_in_progress: "withdrawal",
  buffer: "buffer",
  forced_charge_buffer: "buffer",
  late_charges: "buffer",
}

/** Why each held amount cannot be withdrawn now. */
export function heldLines(held: readonly HeldFunds[], decimals: number): string[] {
  return held
    .filter((h) => BigInt(h.amount) > 0n)
    .map((h) => {
      const key = HELD_REASONS[h.reason.toLowerCase().replace(/[\s-]+/g, "_")] ?? "other"
      return `${usdAtomicFloor(BigInt(h.amount), decimals)}: ${copy.held.reasons[key]}`
    })
}

/** The most the user can withdraw fast: available funds, which never count card credit. */
export function fastWithdrawMax(vault: VaultView): bigint {
  const credit = BigInt(vault.credit)
  const avail = BigInt(vault.available)
  return avail > credit ? avail - credit : 0n
}

export type HistoryKind = "pending" | "settled" | "declined" | "refund" | "reversed"

export interface HistoryRow {
  id: string
  merchant: string
  /** `-$37.40`, or `+$12.00` for a credit. */
  amount: string
  kind: HistoryKind
  status: string
  when: string
  /** The decline reason in words, for a declined row. */
  why: string | undefined
}

const KIND: Readonly<Record<string, HistoryKind>> = {
  pending: "pending",
  authorized: "pending",
  approved: "pending",
  settled: "settled",
  captured: "settled",
  declined: "declined",
  refund: "refund",
  refunded: "refund",
  credit: "refund",
  reversed: "reversed",
  reversal: "reversed",
}

/** One history row as the list shows it. */
export function historyRow(item: HistoryItem, decimals: number, now: number): HistoryRow {
  const kind = KIND[item.status.toLowerCase()] ?? "pending"
  const sign = kind === "refund" ? "+" : "-"
  const when = item.authTime * 1000
  const label = copy.history[kind]
  return {
    id: item.txnId,
    merchant: item.merchant,
    amount: `${sign}${usdAtomicFloor(BigInt(item.amount), decimals)}`,
    kind,
    status: label,
    when: `${formatDateLabel(when, now)}, ${formatTimeLabel(when)}`,
    why: kind === "declined" ? declineWords(item.declineReason) : undefined,
  }
}

/** The cards' newest purchases first. */
export function historyRows(items: readonly HistoryItem[], decimals: number, now: number) {
  return [...items].sort((a, b) => b.authTime - a.authTime).map((i) => historyRow(i, decimals, now))
}
