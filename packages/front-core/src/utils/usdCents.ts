import { DEFAULT_DECIMALS } from "@obsidion/core/constants"

/** Whole cents, rounded up or down in the token's integer arithmetic. */
export function toCents(amount: bigint, decimals: number, up: boolean): bigint {
  if (decimals <= 2) return amount * 10n ** BigInt(2 - decimals)
  const step = 10n ** BigInt(decimals - 2)
  const whole = amount / step
  return up && amount % step !== 0n ? whole + 1n : whole
}

/** `$1,234.56` from whole cents. */
export function usdFromCents(cents: bigint): string {
  const sign = cents < 0n ? "-" : ""
  const abs = cents < 0n ? -cents : cents
  return `${sign}$${(abs / 100n).toLocaleString("en-US")}.${String(abs % 100n).padStart(2, "0")}`
}

/**
 * `$1,234.56` from base units with the cents truncated, as the ticking Savings balance shows them;
 * every Savings dollar figure uses it so none disagrees with the balance by a cent.
 */
export function usdAtomicFloor(atomic: bigint, decimals: number = DEFAULT_DECIMALS): string {
  return usdFromCents(toCents(atomic, decimals, false))
}
