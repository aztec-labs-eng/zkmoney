import { NumberParser } from "@internationalized/number"

// Adobe detects Latin, Arabic, Devanagari, Bengali and full-width digits. Persian
// digits require an arabext locale rather than relying on automatic detection.
const digitParsers = [new NumberParser("en-US"), new NumberParser("fa-IR")]
const digits = new Map<string, string>()

/**
 * Ungrouped amount entry: accept dot, comma or Arabic decimal separators and
 * localized decimal digits. Keep partial input and every digit, including leading
 * and trailing zeroes. Never parse the whole amount through a JS number.
 *
 * Grouping is intentionally unsupported: the canonical validator must reject
 * multiple separators, spaces and more than two fractional digits (e.g. 1,000).
 * Invalid characters are preserved so validation cannot silently discard them.
 */
export function normalizeAmountInput(text: string): string {
  return Array.from(text, (char) => {
    if (char === "," || char === "٫" || char === "．" || char === "，") return "."
    if (!/^\p{Decimal_Number}$/u.test(char) || /^[0-9]$/.test(char)) return char
    const cached = digits.get(char)
    if (cached !== undefined) return cached
    for (const parser of digitParsers) {
      const digit = parser.parse(char)
      if (Number.isInteger(digit) && digit >= 0 && digit <= 9) {
        const canonical = String(digit)
        digits.set(char, canonical)
        return canonical
      }
    }
    return char
  }).join("")
}

/** After decimal syntax/precision validation, can the UI's number preserve every cent? */
export function isSafeAmountNumber(text: string): boolean {
  const [whole, fraction = ""] = text.split(".")
  const cents = BigInt(whole || "0") * 100n + BigInt(fraction.padEnd(2, "0"))
  if (cents > BigInt(Number.MAX_SAFE_INTEGER)) return false
  const fixed = Number(text).toFixed(2).replace(".", "")
  const [numberWhole, numberFraction = ""] = String(Number(text)).split(".")
  const roundTripCents = BigInt(numberWhole) * 100n + BigInt(numberFraction.padEnd(2, "0"))
  return BigInt(fixed) === cents && roundTripCents === cents
}
