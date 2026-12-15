// Display figures of the card tab. Amounts are USD cents as bigint. A float never touches one.
import { fmt } from "../fmt"
import copy from "./card.copy"

/** `123456n` becomes `$1,234.56`. */
export function formatCents(cents: bigint): string {
  const sign = cents < 0n ? "-" : ""
  const abs = cents < 0n ? -cents : cents
  const dollars = (abs / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",")
  return `${sign}$${dollars}.${(abs % 100n).toString().padStart(2, "0")}`
}

/** The dollars and the cents of a hero figure: `$412` and `.60`. */
export function splitCents(cents: bigint): { whole: string; fraction: string } {
  const text = formatCents(cents)
  const at = text.lastIndexOf(".")
  return { whole: text.slice(0, at), fraction: text.slice(at) }
}

/** Parses typed dollars to cents, or undefined while the text is not a valid amount. */
export function parseDollars(text: string): bigint | undefined {
  const match = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(text.trim())
  if (!match) return undefined
  return BigInt(match[1]!) * 100n + BigInt((match[2] ?? "").padEnd(2, "0") || "0")
}

/** `1700000000` seconds as a short local label for `now` seconds: the words of `copy.time`. */
export function untilLabel(atSeconds: number, nowSeconds: number): string {
  const left = atSeconds - nowSeconds
  if (left <= 0) return copy.time.now
  if (left < 3600) return fmt(copy.time.minutes, { n: Math.max(1, Math.ceil(left / 60)) })
  if (left < 86400) return fmt(copy.time.hours, { n: Math.ceil(left / 3600) })
  return fmt(copy.time.days, { n: Math.ceil(left / 86400) })
}

/** The last four digits of a card as the Card System gives them, shown as `•••• 4821`. */
export const maskedCard = (last4: string): string => `•••• ${last4}`
