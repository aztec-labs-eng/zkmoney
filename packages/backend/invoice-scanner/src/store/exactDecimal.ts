/**
 * Money crosses this service only as an exact decimal string.
 *
 * A JS number cannot hold 312.40, and a total that is wrong in the last place is a total a business
 * pays. The columns are NUMERIC, every read casts `::text`, and this guard is what stops a `number`
 * that TypeScript did not catch (a JSON body, an untyped extraction) from reaching them.
 */

/** Up to 18 integer digits and 8 decimal places: wider than any fiat invoice, narrow enough to reject junk. */
const EXACT_DECIMAL = /^(?:0|[1-9]\d{0,17})(?:\.\d{1,8})?$/

/** ISO 4217, as mail-core reports it. */
const CURRENCY = /^[A-Z]{3}$/

export function isExactDecimal(value: unknown): value is string {
  return typeof value === "string" && EXACT_DECIMAL.test(value)
}

/** Throws on anything that is not a non-negative exact decimal string — a `number` included. */
export function assertExactDecimal(value: unknown, label: string): string {
  if (typeof value === "number") {
    throw new TypeError(`${label} must be an exact decimal string, never a number (got ${value})`)
  }
  if (!isExactDecimal(value)) {
    throw new TypeError(
      `${label} must be a non-negative exact decimal string (got ${JSON.stringify(value)})`,
    )
  }
  return value
}

export function assertCurrency(value: unknown, label: string): string {
  if (typeof value !== "string" || !CURRENCY.test(value)) {
    throw new TypeError(`${label} must be an ISO 4217 code (got ${JSON.stringify(value)})`)
  }
  return value
}
