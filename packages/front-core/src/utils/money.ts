import { formatUnits } from "viem"

/**
 * A pot or group amount as it reads on screen. The figure is always positive — which side of a
 * balance it falls on is carried by the surrounding wording ("owes" / "is owed"), never by a sign.
 */
export function money(atomic: bigint, decimals: number): string {
  const value = atomic < 0n ? -atomic : atomic
  return `$${formatUnits(value, decimals)}`
}
