/** Card amounts are token base units with 18 decimals; 1 cent is 10^16. */
export const TOKEN_DECIMALS = 18
const CENT = 10n ** 16n

export const centsOf = (units: bigint): bigint => units / CENT

/** `1,284.50` for a base-unit amount, rounded down to the cent. */
export function formatUsd(units: bigint): string {
  const negative = units < 0n
  const cents = centsOf(negative ? -units : units)
  const whole = (cents / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",")
  return `${negative ? "-" : ""}${whole}.${(cents % 100n).toString().padStart(2, "0")}`
}

/** Parses a typed dollar amount (`50`, `50.5`, `50.25`) into base units; undefined if invalid. */
export function parseUsd(text: string): bigint | undefined {
  const match = /^(\d{1,12})(?:\.(\d{1,2}))?$/.exec(text.trim())
  if (!match) return undefined
  const cents = BigInt(match[1]!) * 100n + BigInt((match[2] ?? "").padEnd(2, "0") || "0")
  return cents > 0n ? cents * CENT : undefined
}
