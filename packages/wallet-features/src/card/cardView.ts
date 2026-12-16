/**
 * What the card tab shows, from what the Card API said. Each function is pure: it takes loaded
 * values and the time, and returns the words and flags a view lays out.
 */
import type {
  CardAuthState,
  CardApplication,
  CardRow,
  CardTransaction,
  PendingDeposit,
  VaultSummary,
  WithdrawBlock,
} from "@obsidion/front-core/headless"
import { formatDateLabel, formatTimeLabel } from "../dateLabels"
import { fmt } from "../fmt"
import { usdFromCents } from "../format"
import copy, {
  declineFallback,
  declines,
  detail,
  holder as holderCopy,
  sheets,
  status,
} from "./card.copy"

/** Base units in one cent: the card token has 18 decimals. */
const UNITS_PER_CENT = 10n ** 16n

/** The token's cents: base units of 18 decimals, with the part under a cent dropped. */
export const unitsToCents = (units: bigint): bigint => units / UNITS_PER_CENT
/** A cent figure in base units. */
export const centsToUnits = (cents: bigint): bigint => cents * UNITS_PER_CENT
/** `$1,234.56` from base units, the part under a cent dropped. */
export const usdUnits = (units: bigint): string => usdFromCents(unitsToCents(units))

/** Where the card setup stands: what the tab asks of the user next. */
export type SetupStep =
  | "unavailable"
  | "locked"
  | "unbound"
  | "apply"
  | "pending"
  | "declined"
  | "createVault"
  | "issueCard"
  | "addCard"
  | "ready"

export interface SetupFacts {
  auth: CardAuthState
  /** Undefined until the application is read. */
  application: CardApplication | undefined
  vaults: readonly { address: string }[] | undefined
  cards: readonly CardRow[] | undefined
}

/** The card a Vault's current card is: the newest card that is not cancelled. */
export function currentCard(cards: readonly CardRow[], vault?: string): CardRow | undefined {
  return [...cards]
    .filter((c) => c.status !== "cancelled" && (vault === undefined || c.vault === vault))
    .sort((a, b) => b.issuedAt - a.issuedAt)[0]
}

/** The step the user is at. The chain and the Card System decide it: nothing is kept on the device. */
export function setupStep({ auth, application, vaults, cards }: SetupFacts): SetupStep | undefined {
  if (auth.status === "unconfigured") return "unavailable"
  if (auth.status === "locked") return "locked"
  if (auth.status === "unbound") return "unbound"
  if (!application || !vaults || !cards) return undefined
  if (application.status === "none") return "apply"
  if (application.status === "pending") return "pending"
  if (application.status === "declined") return "declined"
  const vault = vaults[0]
  if (!vault) return "createVault"
  const card = currentCard(cards, vault.address)
  if (!card) return "issueCard"
  if (card.activeFrom === undefined) return "addCard"
  return "ready"
}

export type CardState =
  | "issuing"
  | "settingUp"
  | "active"
  | "locked"
  | "providerLocked"
  | "providerClosed"
  | "exitLocked"
  | "cancelled"

/** What the card can do now. Seconds are unix seconds. */
export function cardState(card: CardRow, nowSeconds: number): CardState {
  if (card.status === "cancelled") return "cancelled"
  if (card.status === "issuing") return "issuing"
  if (card.systemLock) return "exitLocked"
  if (card.providerLock === "final") return "providerClosed"
  if (card.providerLock === "liftable") return "providerLocked"
  if (card.userLock) return "locked"
  if (card.activeFrom === undefined || nowSeconds < card.activeFrom) return "settingUp"
  return "active"
}

/** Whether the card shows as a card that spends: one it can be locked on, or replaced. */
export const isLive = (state: CardState): boolean => state !== "cancelled" && state !== "issuing"

export interface HomeView {
  /** Funds that can pay a purchase now: zero while the card cannot spend. */
  spendNow: bigint
  /** The whole figure the card shows, and the part under a dollar. */
  dollars: string
  cents: string
  held: string
  state: CardState
  canSpend: boolean
  canWithdraw: bigint
  /** Funds a refund returned that only card purchases spend. */
  note: string | undefined
}

/** Splits `$1,234.56` into `$1,234` and `.56`. */
export function splitFigure(figure: string): { dollars: string; cents: string } {
  const at = figure.lastIndexOf(".")
  return at < 0
    ? { dollars: figure, cents: "" }
    : { dollars: figure.slice(0, at), cents: figure.slice(at) }
}

export function homeView(card: CardRow, summary: VaultSummary, nowSeconds: number): HomeView {
  const state = cardState(card, nowSeconds)
  const canSpend = state === "active"
  const spendNow = canSpend ? summary.available : 0n
  const { dollars, cents } = splitFigure(usdUnits(spendNow))
  return {
    spendNow,
    dollars,
    cents,
    held: fmt(copy.held, { held: usdUnits(summary.backing), total: usdUnits(summary.final) }),
    state,
    canSpend,
    canWithdraw: summary.withdrawable,
    note: undefined,
  }
}

/** The line under the card: why it cannot spend, or what a lock does not stop. */
export function cardNotice(
  state: CardState,
  card: CardRow,
  nowSeconds: number,
): { tone: "info" | "warning"; text: string } | undefined {
  switch (state) {
    case "locked":
      return { tone: "warning", text: copy.lockDoesNotStop }
    case "settingUp":
      return {
        tone: "info",
        text: fmt(copy.settingUp, {
          time: card.activeFrom === undefined ? "soon" : formatTimeLabel(card.activeFrom * 1000),
          minutes: "3",
        }),
      }
    case "providerLocked":
      return { tone: "warning", text: copy.providerLocked }
    case "providerClosed":
      return { tone: "warning", text: copy.providerLockedFinal }
    case "exitLocked":
      return { tone: "info", text: copy.exitLocked }
    default:
      void nowSeconds
      return undefined
  }
}

const BLOCK_COPY: Readonly<Record<WithdrawBlock, string>> = {
  buffer: sheets.blockBuffer,
  openTransactions: sheets.blockOpenTransactions,
  pendingDeposit: sheets.blockPendingDeposit,
  shortfall: sheets.blockShortfall,
  exitRequested: sheets.blockExitRequested,
  withdrawalOpen: sheets.blockWithdrawalOpen,
  other: sheets.blockOther,
}

/** Why funds in the vault are not withdrawable now, in words. */
export function withdrawBlocks(summary: VaultSummary): readonly string[] {
  return summary.reasons.map((reason) =>
    BLOCK_COPY[reason].replace("{amount}", usdUnits(summary.buffer)),
  )
}

/** One line for each deposit that is not available yet. */
export function pendingDepositLines(
  deposits: readonly PendingDeposit[],
  nowSeconds: number,
  now: number,
): readonly string[] {
  return deposits
    .filter((d) => d.availableAt > nowSeconds)
    .map((d) =>
      fmt(sheets.depositWhen, {
        amount: usdUnits(d.amount),
        time: `${formatDateLabel(d.availableAt * 1000, now)}, ${formatTimeLabel(
          d.availableAt * 1000,
        )}`,
      }),
    )
}

export interface CapsView {
  now: string
  pending: string | undefined
}

export function capsView(summary: VaultSummary, now: number): CapsView {
  const { caps, pendingCaps } = summary
  return {
    now: fmt(sheets.capsNow, { perTxn: usdUnits(caps.perTxn), perDay: usdUnits(caps.perDay) }),
    pending: pendingCaps
      ? fmt(sheets.capsPending, {
          perTxn: usdUnits(pendingCaps.perTxn),
          perDay: usdUnits(pendingCaps.perDay),
          time: `${formatDateLabel(pendingCaps.from * 1000, now)}, ${formatTimeLabel(
            pendingCaps.from * 1000,
          )}`,
        })
      : undefined,
  }
}

export interface TransactionRow {
  id: string
  title: string
  subtitle: string
  amount: string
  /** The figure's tone: a refund is a credit, a declined purchase is struck through. */
  tone: "debit" | "credit" | "struck"
  status: CardTransaction["status"]
}

const sign = (cents: bigint): string => (cents < 0n ? "+" : "−")

/** A row of the list: merchant, status and day, and the amount in dollars. */
export function transactionRow(tx: CardTransaction, now: number): TransactionRow {
  const at = tx.at * 1000
  const day = formatDateLabel(at, now)
  const when = day === "Today" ? `${day}, ${formatTimeLabel(at)}` : day
  const cents = tx.amountCents < 0n ? -tx.amountCents : tx.amountCents
  return {
    id: tx.id,
    title: tx.merchant,
    subtitle: `${status[tx.status]} · ${when}`,
    amount: `${sign(tx.amountCents)}${usdFromCents(cents)}`,
    tone: tx.status === "declined" ? "struck" : tx.amountCents < 0n ? "credit" : "debit",
    status: tx.status,
  }
}

export interface DetailLine {
  label: string
  value: string
}

/** The decline reason as the user reads it. */
export const declineWords = (code: string | undefined): string =>
  code === undefined ? declineFallback : declines[code] ?? declineFallback

/** The detail sheet's lines for one transaction. */
export function transactionDetail(
  tx: CardTransaction,
  card: CardRow | undefined,
): readonly DetailLine[] {
  const at = tx.at * 1000
  const lines: DetailLine[] = [
    { label: detail.type, value: tx.amountCents < 0n ? detail.refund : detail.sale },
    { label: detail.date, value: `${formatDateLabel(at, at)}, ${formatTimeLabel(at)}` },
    { label: detail.status, value: status[tx.status] },
  ]
  if (tx.category) lines.push({ label: detail.merchantType, value: tx.category })
  if (tx.localAmount)
    lines.push({
      label: detail.localAmount,
      value: `${tx.localAmount}${tx.localCurrency ? ` ${tx.localCurrency}` : ""}`,
    })
  if (tx.fxFeeCents !== undefined)
    lines.push({ label: detail.fxFee, value: usdFromCents(tx.fxFeeCents) })
  if (card) lines.push({ label: detail.card, value: `•••• ${card.last4}` })
  if (tx.status === "declined")
    lines.push({ label: detail.reason, value: declineWords(tx.declineReason) })
  if (tx.duringLock) lines.push({ label: detail.status, value: detail.duringLock })
  return lines
}

export interface CardHistoryRow {
  id: string
  line: string
}

/** Cancelled and replaced cards, newest first, for the history. */
export function cardHistory(cards: readonly CardRow[]): readonly CardHistoryRow[] {
  return [...cards]
    .filter((c) => c.status === "cancelled" || c.retiredFrom !== undefined)
    .sort((a, b) => b.issuedAt - a.issuedAt)
    .map((c) => {
      const next = cards.find((n) => n.id === c.replacedBy)
      return {
        id: c.id,
        line: fmt(copy.oldCardLine, {
          last4: c.last4,
          status: next ? fmt(copy.replacedBy, { last4: next.last4 }) : copy.cancelled,
        }),
      }
    })
}

export interface ExitView {
  amount: string
  payoutAt: number
  /** The payout is open: the user takes the funds now. */
  ready: boolean
  /** Funds still to take. */
  left: bigint
  body: string
}

export function exitView(summary: VaultSummary, nowSeconds: number): ExitView | undefined {
  const exit = summary.exit
  if (!exit) return undefined
  const left = exit.amount - exit.paidOut
  const at = exit.payoutAt * 1000
  return {
    amount: usdUnits(exit.amount),
    payoutAt: exit.payoutAt,
    ready: nowSeconds >= exit.payoutAt && left > 0n,
    left,
    body: fmt(sheets.exitWaitingBody, {
      amount: usdUnits(left),
      time: `${formatDateLabel(at, at)}, ${formatTimeLabel(at)}`,
    }),
  }
}

export interface HolderView {
  /** The Vault's cardholder is not this account. */
  elsewhere: boolean
  /** When the pending change to this account applies, in unix seconds. */
  pendingAt: number | undefined
  pendingLine: string | undefined
}

const sameAddress = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase()

/** Whether this account is the Vault's cardholder, and a change that waits to name it. */
export function holderView(
  holder: { current: string; next: string | undefined; nextFrom: bigint },
  account: string,
  now: number,
): HolderView {
  const pending = holder.next !== undefined && sameAddress(holder.next, account)
  const at = pending ? Number(holder.nextFrom) * 1000 : undefined
  return {
    elsewhere: !sameAddress(holder.current, account),
    pendingAt: pending ? Number(holder.nextFrom) : undefined,
    pendingLine:
      at === undefined
        ? undefined
        : fmt(holderCopy.pending, {
            time: `${formatDateLabel(at, now)}, ${formatTimeLabel(at)}`,
          }),
  }
}
