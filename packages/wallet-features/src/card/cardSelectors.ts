// Pure selectors over the card snapshot. They take the current time as an argument.
import type { CardSnapshot, CardSummary, TransactionRow } from "@obsidion/sdk/card"
import copy from "./card.copy"
import { formatCents, untilLabel } from "./cardFormat"

/** Which screen the card tab shows. */
export type CardStage =
  | "get"
  | "apply"
  | "pending"
  | "declined"
  | "setup"
  | "card"

export function stageOf(snapshot: CardSnapshot): CardStage {
  const { application, card } = snapshot
  if (card?.vault) return "card"
  if (card) return "setup"
  if (!application) return "get"
  if (application.status === "pending") return "pending"
  if (application.status === "declined") return "declined"
  return "setup"
}

export type SetupStepState = "done" | "current" | "todo"

/** The four steps of the setup list, from what the snapshot already shows. */
export function setupSteps(snapshot: CardSnapshot): { id: string; state: SetupStepState }[] {
  const hasCard = snapshot.card !== undefined
  const hasVault = snapshot.card?.vault != null
  const state = (done: boolean, current: boolean): SetupStepState =>
    done ? "done" : current ? "current" : "todo"
  return [
    { id: "approved", state: "done" },
    { id: "create", state: state(hasCard, !hasCard) },
    { id: "vault", state: state(hasVault, hasCard && !hasVault) },
    { id: "fund", state: state(false, hasVault) },
  ]
}

export type Hero = {
  /** What the user can withdraw now. */
  available: bigint
  held: bigint
  total: bigint
}

export function heroOf(summary: CardSummary): Hero {
  const held = summary.balance > summary.availableFunds ? summary.balance - summary.availableFunds : 0n
  return { available: summary.availableFunds, held, total: summary.balance }
}

export function holdLines(summary: CardSummary): { reason: string; amount: string }[] {
  return summary.holds.map((hold) => ({
    reason: copy.holds[hold.reason],
    amount: formatCents(hold.amount),
  }))
}

export function depositLines(summary: CardSummary, nowSeconds: number) {
  return summary.pendingDeposits.map((deposit) => ({
    amount: formatCents(deposit.amount),
    when: untilLabel(deposit.availableAt, nowSeconds),
  }))
}

export const declineWords = (row: Pick<TransactionRow, "declineReason">): string | undefined =>
  row.declineReason ? copy.decline[row.declineReason] : undefined

/** The signed amount a row shows: a refund adds, and a purchase takes. */
export function signedAmount(row: Pick<TransactionRow, "status" | "amount">): string {
  const text = formatCents(row.amount)
  return row.status === "refunded" || row.status === "reversed" ? `+${text}` : `-${text}`
}

export type CapsView = {
  perTx: bigint
  perDay: bigint
  pending?: { perTx: bigint; perDay: bigint; when: string }
}

/** The caps now, and the change that waits for its delay, which shows as pending until it applies. */
export function capsView(summary: CardSummary, nowSeconds: number): CapsView {
  const { pending } = summary.caps
  const waiting = pending && pending.appliesAt > nowSeconds
  return {
    perTx: summary.caps.perTx,
    perDay: summary.caps.perDay,
    ...(waiting
      ? {
          pending: {
            perTx: pending.perTx,
            perDay: pending.perDay,
            when: untilLabel(pending.appliesAt, nowSeconds),
          },
        }
      : {}),
  }
}

export type ExitView =
  | { phase: "none" }
  | { phase: "waiting"; amount: bigint; when: string }
  | { phase: "ready"; amount: bigint }

export function exitView(summary: CardSummary, nowSeconds: number): ExitView {
  const { exit } = summary
  if (!exit) return { phase: "none" }
  return exit.payoutAt > nowSeconds
    ? { phase: "waiting", amount: exit.amount, when: untilLabel(exit.payoutAt, nowSeconds) }
    : { phase: "ready", amount: exit.amount }
}

/** Why the lock toggle cannot be turned off, or undefined when the user may unlock. */
export function lockedByOther(
  card: { providerLocked: boolean; systemLocked: boolean },
  summary: CardSummary | undefined,
): string | undefined {
  if (summary?.exit) return copy.card.exitLocked
  if (card.providerLocked || card.systemLocked) return copy.card.providerLocked
  return undefined
}

/** The words of an error from the Card System or the chain. */
export function errorWords(error: unknown): string {
  const code = (error as { code?: unknown } | undefined)?.code
  if (typeof code === "string" && code in copy.errors) {
    return copy.errors[code as keyof typeof copy.errors]
  }
  if (error instanceof Error && /expired/i.test(error.message)) return copy.errors.expired
  return copy.errors.generic
}
