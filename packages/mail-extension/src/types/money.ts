/**
 * Money as it crosses every seam in this package.
 *
 * An amount read off an invoice reaches a commitment, an escrow and a payment. A float anywhere on
 * that path silently changes what is owed, so `DecimalString` is branded: the only way to obtain
 * one is `decimalString` or `tryDecimalString`, and neither accepts a number.
 */

declare const decimal: unique symbol

/** A finite decimal, digits and at most one point. No exponent, no separators, no whitespace. */
export type DecimalString = string & { readonly [decimal]: "decimal" }

/** ISO 4217, upper case. */
export type CurrencyCode = string

export interface Money {
  readonly amount: DecimalString
  readonly currency: CurrencyCode
}

const DECIMAL = /^-?(0|[1-9][0-9]*)(\.[0-9]+)?$/

export function isDecimalString(value: string): value is DecimalString {
  return DECIMAL.test(value)
}

/** Throws rather than coercing: an amount that did not parse is not an amount. */
export function decimalString(value: string): DecimalString {
  if (!isDecimalString(value))
    throw new RangeError(`not a decimal amount: ${JSON.stringify(value)}`)
  return value
}

/** For values that are allowed to be absent, such as an amount a document omitted. */
export function tryDecimalString(value: string | null | undefined): DecimalString | null {
  if (value === null || value === undefined) return null
  const trimmed = value.trim()
  return isDecimalString(trimmed) ? trimmed : null
}

/** A credit note is negative. Nothing on the payment path may accept one. */
export function isNegative(value: DecimalString): boolean {
  return value.startsWith("-")
}
