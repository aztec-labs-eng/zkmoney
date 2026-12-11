/** Dollar figures the Selectors show, in bigint arithmetic that Hermes runs as it is. */
import type { Money } from "@obsidion/front-core/headless"

/** `1234.57`: a balance rounded half up to cents, ungrouped; `0.00` for none. */
export function fixedCents(balance: { atomic: bigint; decimals: number } | null): string {
  if (!balance) return "0.00"
  const shift = balance.decimals - 2
  const cents =
    shift >= 0
      ? (balance.atomic + 10n ** BigInt(shift) / 2n) / 10n ** BigInt(shift)
      : balance.atomic * 10n ** BigInt(-shift)
  return `${cents / 100n}.${String(cents % 100n).padStart(2, "0")}`
}

/** `12.5`: an amount as an amount field holds it, exact, with no trailing zeros. */
export function plainDecimal({ atomic, decimals }: Money): string {
  const unit = 10n ** BigInt(decimals)
  const fraction = String(atomic % unit)
    .padStart(decimals, "0")
    .replace(/0+$/, "")
  return fraction ? `${atomic / unit}.${fraction}` : String(atomic / unit)
}

/** `$12.34`, rounded half up to cents. */
export const usdCents = (money: Money): string => `$${fixedCents(money)}`
