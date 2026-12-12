/** Selectors and formatting of the card tab: pure, over values the controller already holds. */
import type {
  ApplicationState,
  CardBalances,
  CardStatus,
  CardSummary,
} from "@obsidion/front-core/headless"
import copy from "./card.copy"

/** `1234n` cents as `$12.34`. Never goes through a float. */
export function formatCents(cents: bigint): string {
  const negative = cents < 0n
  const abs = negative ? -cents : cents
  const whole = (abs / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",")
  const fraction = (abs % 100n).toString().padStart(2, "0")
  return `${negative ? "-" : ""}$${whole}.${fraction}`
}

/** A dollar amount the user typed, as cents. Undefined when it is not a positive amount of at most two decimals. */
export function parseDollars(text: string): bigint | undefined {
  const match = /^\s*(\d{1,12})(?:\.(\d{1,2}))?\s*$/.exec(text)
  if (!match) return undefined
  const cents = BigInt(match[1] ?? "0") * 100n + BigInt((match[2] ?? "").padEnd(2, "0") || "0")
  return cents > 0n ? cents : undefined
}

const fill = (template: string, values: Record<string, string>) =>
  template.replace(/\{(\w+)\}/g, (_, key: string) => values[key] ?? "")

/** A span of seconds as the largest whole unit. */
export function formatDuration(seconds: bigint): string {
  const n = Number(seconds)
  if (n % 86_400 === 0 && n >= 86_400) return fill(copy.duration.days, { n: String(n / 86_400) })
  if (n % 3_600 === 0 && n >= 3_600) return fill(copy.duration.hours, { n: String(n / 3_600) })
  if (n % 60 === 0 && n >= 60) return fill(copy.duration.minutes, { n: String(n / 60) })
  return fill(copy.duration.seconds, { n: String(n) })
}

/** A time that is `applyAt` unix seconds, as a short local date and time. */
export function formatApplyAt(applyAt: bigint, locale?: string): string {
  return new Date(Number(applyAt) * 1000).toLocaleString(locale, {
    dateStyle: "medium",
    timeStyle: "short",
  })
}

export const applicationText = (state: ApplicationState): string => copy.application[state]

export const declineText = (reason: string): string =>
  (copy.declineReason as Record<string, string>)[reason] ?? copy.declineReason.system_decline

/** What the card shows as its state: locked by whom, or its own status. */
export function cardState(card: CardSummary): {
  label: string
  locks: readonly ("user" | "provider" | "system")[]
} {
  const locks = [
    ...(card.userLocked ? (["user"] as const) : []),
    ...(card.providerLocked ? (["provider"] as const) : []),
    ...(card.systemLocked ? (["system"] as const) : []),
  ]
  const label =
    card.status === "cancelled"
      ? copy.details.state.cancelled
      : card.status === "issued"
      ? copy.details.state.issued
      : locks.length > 0
      ? copy.details.state.locked
      : copy.details.state.active
  return { label, locks }
}

/** The sentences that say why part of the Vault's tokens cannot be withdrawn or spent. */
export function heldReasons(b: CardBalances): string[] {
  const lines: string[] = []
  if (b.pendingCents > 0n)
    lines.push(fill(copy.details.held.pending, { amount: formatCents(b.pendingCents) }))
  if (b.reservedCents > 0n)
    lines.push(fill(copy.details.held.reserved, { amount: formatCents(b.reservedCents) }))
  if (b.shortfallCents > 0n)
    lines.push(fill(copy.details.held.shortfall, { amount: formatCents(b.shortfallCents) }))
  if (b.creditCents > 0n)
    lines.push(fill(copy.details.held.credit, { amount: formatCents(b.creditCents) }))
  return lines.length > 0 ? lines : [copy.details.held.none]
}

/** The step the card tab shows next, from what the Card System says. */
export type CardStep = "apply" | "waiting" | "declined" | "attach" | "card"

export function nextStep(status: CardStatus): CardStep {
  const { application, card } = status
  if (card?.status === "active") return "card"
  if (card?.status === "issued") return "attach"
  if (application === "none") return "apply"
  if (application === "declined") return "declined"
  return "waiting"
}

export { fill as fillCopy }
