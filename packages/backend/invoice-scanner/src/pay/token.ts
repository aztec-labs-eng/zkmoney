/**
 * Tokens and base units.
 *
 * An invoiced total is an exact decimal string; a swap is denominated in whole base units. The
 * conversion between them is the one place a rounding decision could be made, so it refuses to make
 * one: a total with more decimal places than the token holds throws instead of rounding.
 */

import { assertExactDecimal } from "../store/exactDecimal.js"

export interface TokenRef {
  /** L2 token address, as the wallet renders it. */
  address: string
  symbol: string
  decimals: number
}

/** Whole base units, decimal, non-negative. Wide enough for any uint128 balance. */
const BASE_UNITS = /^(?:0|[1-9]\d{0,38})$/

export function assertBaseUnits(value: unknown, label: string): string {
  if (typeof value === "number") {
    throw new TypeError(`${label} must be a base-unit string, never a number (got ${value})`)
  }
  if (typeof value !== "string" || !BASE_UNITS.test(value)) {
    throw new TypeError(`${label} must be whole base units (got ${JSON.stringify(value)})`)
  }
  return value
}

export function assertDecimals(decimals: number, label: string): number {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 38) {
    throw new RangeError(`${label} decimals must be an integer 0-38 (got ${decimals})`)
  }
  return decimals
}

/** "287.85" at 6 decimals is "287850000". More places than the token holds is an error, not a round. */
export function toBaseUnits(value: string, decimals: number): string {
  assertExactDecimal(value, "amount")
  assertDecimals(decimals, "token")
  const [whole, fraction = ""] = value.split(".")
  if (fraction.length > decimals) {
    throw new RangeError(`${value} needs ${fraction.length} decimals; the token holds ${decimals}`)
  }
  return (
    BigInt(whole!) * 10n ** BigInt(decimals) +
    BigInt(fraction.padEnd(decimals, "0") || "0")
  ).toString()
}

export function fromBaseUnits(units: string, decimals: number): string {
  assertBaseUnits(units, "units")
  assertDecimals(decimals, "token")
  if (decimals === 0) return units
  const padded = units.padStart(decimals + 1, "0")
  const whole = padded.slice(0, -decimals)
  const fraction = padded.slice(-decimals).replace(/0+$/, "")
  return fraction.length > 0 ? `${whole}.${fraction}` : whole
}
