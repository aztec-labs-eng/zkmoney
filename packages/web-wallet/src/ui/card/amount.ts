import { parseUnits } from "viem"

/** The card token has 18 decimals. */
const DECIMALS = 18

/** A typed dollar amount in base units, or undefined while it is not a positive amount. */
export function parseCardAmount(text: string): bigint | undefined {
  const trimmed = text.trim()
  if (!/^\d+(\.\d{0,2})?$/.test(trimmed)) return undefined
  const units = parseUnits(trimmed, DECIMALS)
  return units > 0n ? units : undefined
}
