// The only bigint-to-display module for Earn. Every amount off the port is an 18-decimal base
// unit; the screens format here and never touch `Number` dollars themselves.
import { formatUnits, parseUnits } from "viem"
import type { EarnToken } from "@obsidion/front-core"
import { parseAmount, tokenAmount, usdBalance, usdFigure } from "../../ui/format"

const DAI_DECIMALS = 18
const ATOMIC_PER_CENT = 10n ** 16n
const ATOMIC_PER_MICRO = 10n ** 12n

function abs(atomic: bigint): bigint {
  return atomic < 0n ? -atomic : atomic
}

/** ASCII minus before a magnitude, as the activity rows write `-$25.00`. */
function signed(atomic: bigint, magnitude: string): string {
  return atomic < 0n ? `-${magnitude}` : magnitude
}

/** `1,234` — whole dollars with thousands separators. */
function grouped(dollars: bigint): string {
  return dollars.toLocaleString("en-US")
}

/** `$1,234.56` — the grouped two-decimal figure for balances and headline values. */
export function usdAtomic(atomic: bigint): string {
  return signed(atomic, usdBalance(formatUnits(abs(atomic), DAI_DECIMALS)))
}

/** `$115` / `$0.50` / `<$0.01` — fee and detail rows; whole amounts drop the cents. */
export function usdFigureAtomic(atomic: bigint): string {
  return signed(atomic, usdFigure(formatUnits(abs(atomic), DAI_DECIMALS)))
}

/** `$1,000` / `$1,000.02` — grouped dollars rounded to cents, cents only when present. */
export function usdCompactAtomic(atomic: bigint): string {
  const cents = (abs(atomic) + ATOMIC_PER_CENT / 2n) / ATOMIC_PER_CENT
  const whole = grouped(cents / 100n)
  const frac = cents % 100n
  return signed(atomic, frac === 0n ? `$${whole}` : `$${whole}.${String(frac).padStart(2, "0")}`)
}

/** `$3.3k` / `$10k` / `$850` axis labels. */
export function usdKilo(n: number): string {
  if (n >= 1000) {
    const k = n / 1000
    return `$${(Number.isInteger(k) ? k : k.toFixed(1)).toString().replace(/\.0$/, "")}k`
  }
  return `$${Math.round(n)}`
}

/** A value split into the two-decimal figure and the four digits that tick beneath it; floored. */
export function splitTicking(atomic: bigint): { whole: string; ticking: string } {
  const micro = atomic > 0n ? atomic / ATOMIC_PER_MICRO : 0n
  const cents = micro / 10_000n
  return {
    whole: `$${grouped(cents / 100n)}.${String(cents % 100n).padStart(2, "0")}`,
    ticking: String(micro % 10_000n).padStart(4, "0"),
  }
}

/** `951.23 zk-sUSDS` — a share amount in the position token's own units. */
export function sharesLabel(atomic: bigint, token: EarnToken): string {
  return `${tokenAmount(formatUnits(atomic, token.decimals))} ${token.symbol}`
}

/**
 * Typed dollars (`1,000`, `$25.50`) as DAI base units; null when the text is not an amount the
 * wallet accepts (`amountError` shape: up to two decimal places). `0` parses to `0n`.
 */
export function parseUsdToAtomic(text: string): bigint | null {
  const cleaned = text.trim().replace(/^\$/, "").replace(/,/g, "")
  if (Number.isNaN(parseAmount(cleaned))) return null
  return parseUnits(cleaned, DAI_DECIMALS)
}
