import { formatUnits, parseUnits } from "viem"
import { AMOUNT_MAX_DECIMALS, decimalPlaces, isDecimalAmount } from "./validate"

// eslint-disable-next-line no-restricted-syntax -- ZKM-1778
const SEPARATORS = new Set([",", "٫", "．", "，"])

// Every decimal digit the runtime can format, keyed by glyph. Algorithmic systems (roman…) are filtered out.
// eslint-disable-next-line no-restricted-syntax -- ZKM-1778
const DIGITS = new Map<string, string>()
for (const numberingSystem of Intl.supportedValuesOf("numberingSystem"))
  for (let d = 0; d <= 9; d++) {
    const glyph = new Intl.NumberFormat("en", { numberingSystem }).format(d)
    if (/^\p{Nd}$/u.test(glyph)) DIGITS.set(glyph, String(d))
  }

/**
 * Ungrouped amount entry: dot, comma or Arabic decimal separators and localized digits folded to
 * ASCII, every other character kept so validation still sees it. Never goes through a JS number.
 */
export function normalizeAmountInput(text: string): string {
  return Array.from(text, (c) => (SEPARATORS.has(c) ? "." : DIGITS.get(c) ?? c)).join("")
}

/** After decimal syntax/precision validation, can the UI's number preserve every cent? */
export function isSafeAmountNumber(text: string): boolean {
  const [whole, fraction = ""] = text.split(".")
  const digits = fraction.replace(/0+$/, "")
  return String(Number(text)) === `${BigInt(whole || "0")}${digits && `.${digits}`}`
}

/** Why typed amount text is refused: not a plain decimal, past `places` decimals, or too large. */
export type AmountProblem =
  | { kind: "notNumber" }
  | { kind: "places"; places: number }
  | { kind: "tooLarge" }

/**
 * What the wallet refuses in typed amount text; nothing while the field is empty. A field read with
 * `parseUnits` passes its token's `decimals`: it takes that precision and never goes through a JS
 * number, so it skips the number check.
 */
export function amountProblem(text: string, decimals?: number): AmountProblem | undefined {
  if (!text) return undefined
  if (!isDecimalAmount(text)) return { kind: "notNumber" }
  const places = decimals ?? AMOUNT_MAX_DECIMALS
  if (decimalPlaces(text) > places) return { kind: "places", places }
  if (decimals === undefined && !isSafeAmountNumber(text)) return { kind: "tooLarge" }
  return undefined
}

/** Wallet-side amount: what the user wants to land plus the fee, decimal-safe. */
export function chargedAmount(amount: string, fee: string, decimals: number): string | undefined {
  try {
    return formatUnits(parseUnits(amount.trim(), decimals) + parseUnits(fee, decimals), decimals)
  } catch {
    return undefined
  }
}
