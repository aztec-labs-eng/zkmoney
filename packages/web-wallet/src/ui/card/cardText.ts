import { WalletError } from "@obsidion/core/errors"
import { cardRefusal } from "@obsidion/front-core"
import copy from "@obsidion/wallet-features/card/card.copy"
import { withdrawRefusal } from "@obsidion/wallet-features/flows/card/cardFlows"
import { usdFromCents } from "@obsidion/wallet-features/format"

export const money = (cents: number | bigint): string =>
  usdFromCents(BigInt(Math.trunc(Number(cents))))

/** `$412` and `60`, as the balance figure draws them. */
export function figureParts(cents: number): { dollars: string; cents: string } {
  const whole = Math.trunc(cents / 100)
  return {
    dollars: `$${whole.toLocaleString("en-US")}`,
    cents: `.${String(cents % 100).padStart(2, "0")}`,
  }
}

/** The L2 time and date of a unix-seconds value, in the device's time zone. */
export function whenLabel(seconds: number): string {
  const date = new Date(seconds * 1000)
  return `${date.toLocaleDateString("en-US", { day: "numeric", month: "short" })}, ${date
    .getHours()
    .toString()
    .padStart(2, "0")}:${date.getMinutes().toString().padStart(2, "0")}`
}

/** Words for a failed card action. A tier 2 route's "not available" answer is shown as the server gave it. */
export function failureWords(error: unknown): string {
  const refusal = cardRefusal(error)
  if (refusal && (refusal.status === 501 || refusal.error.endsWith("_NOT_AVAILABLE"))) {
    return `${copy.errors.tier2} (${refusal.error})`
  }
  if (withdrawRefusal(error)) return copy.errors.withdrawNotAvailable
  if (refusal) return `${copy.errors.generic} (${refusal.error || refusal.status})`
  if (error instanceof WalletError) return `${copy.errors.generic} (${error.code})`
  return copy.errors.generic
}

export function declineWords(code: string | undefined): string {
  return (code && copy.declines[code]) || copy.declineOther
}

export function fundsReasonWords(code: string): string {
  return copy.funds.reasons[code] ?? code
}

/** A note for a charge that the vault could not pay in full. */
export function shortfallNote(shortfallCents: number): string {
  return shortfallCents > 0 ? ` · ${money(shortfallCents)} not paid yet` : ""
}
