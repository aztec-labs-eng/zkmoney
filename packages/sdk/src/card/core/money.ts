// The Card System counts USD cents. The Oxide token has 18 decimals, so 1 cent is 10^16 base units.

export const BASE_UNITS_PER_CENT = 10n ** 16n

export const centsToBaseUnits = (cents: bigint): bigint => cents * BASE_UNITS_PER_CENT

/** Rounds down: a part of a cent has no card value. */
export const baseUnitsToCents = (units: bigint): bigint => units / BASE_UNITS_PER_CENT

/** Parses a decimal dollar amount such as `12.5` to cents with no float. Throws on an unreadable value. */
export function dollarsToCents(text: string): bigint {
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(text.trim())
  if (!match) throw new Error(`"${text}" is not an amount in dollars and cents.`)
  return BigInt(match[1]!) * 100n + BigInt((match[2] ?? "").padEnd(2, "0") || "0")
}

/** `1234n` becomes `12.34`. */
export function centsToDollars(cents: bigint): string {
  const sign = cents < 0n ? "-" : ""
  const abs = cents < 0n ? -cents : cents
  return `${sign}${abs / 100n}.${(abs % 100n).toString().padStart(2, "0")}`
}
