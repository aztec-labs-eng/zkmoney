/**
 * Minor units both ways, by string arithmetic. The extractor keeps an amount as a decimal string
 * precisely so it never passes through a float, and a commitment binds an integer, so the
 * conversion between them must not reintroduce one.
 */

/** ISO 4217 minor units, read off `Intl` rather than a table this package has to keep current. */
export function currencyExponent(currency: string): number {
  try {
    const format = new Intl.NumberFormat("en", { style: "currency", currency })
    return format.resolvedOptions().maximumFractionDigits ?? 0
  } catch {
    return 0
  }
}

/**
 * `"500.00"` in EUR to `50000n`. Rejects more fraction digits than the currency has, rather than
 * rounding: an amount the escrow cannot express is an amount the payer did not agree to.
 */
export function toMinorUnits(decimal: string, currency: string): bigint {
  const value = decimal.trim()
  if (!/^\d+(\.\d+)?$/.test(value)) throw new Error(`amount is not a positive decimal: ${decimal}`)

  const exponent = currencyExponent(currency)
  const [whole = "0", fraction = ""] = value.split(".")
  if (fraction.replace(/0+$/, "").length > exponent) {
    throw new Error(`amount ${decimal} is finer than ${currency} minor units`)
  }
  return BigInt(whole + fraction.slice(0, exponent).padEnd(exponent, "0"))
}

/** `50000n` in EUR to `"500.00"`: the inverse of `toMinorUnits`. */
export function toDecimal(amount: bigint, currency: string): string {
  const exponent = currencyExponent(currency.trim().toUpperCase())
  if (exponent === 0) return amount.toString()
  const scale = 10n ** BigInt(exponent)
  return `${amount / scale}.${(amount % scale).toString().padStart(exponent, "0")}`
}

/** `50000n` in EUR to `"500.00 EUR"`. */
export function formatMinorUnits(amount: bigint, currency: string): string {
  const code = currency.trim().toUpperCase()
  return `${toDecimal(amount, code)} ${code}`
}

/** The three codes the invoice leaves read, packed big-endian: `invoice_leaf::sweep`'s constants. */
const CODES: Record<string, bigint> = { GBP: 0x474250n, USD: 0x555344n, EUR: 0x455552n }

/** `amount::currency_code`: an ISO-4217 code as the leaves publish one, or null for any other. */
export function packCurrency(code: string): bigint | null {
  return CODES[code.trim().toUpperCase()] ?? null
}

/** The code a packed currency names, or null for a value the leaves never write. */
export function unpackCurrency(packed: bigint): string | null {
  for (const [code, value] of Object.entries(CODES)) if (value === packed) return code
  return null
}
