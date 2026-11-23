// hermes-check: skipped until S9 -- ZKM-2271
// eslint-disable-next-line @typescript-eslint/no-restricted-imports -- ZKM-2271
import { formatUnits, parseUnits } from "viem"

/** A link's amount in base units. The page's figure is the note's exact `formatUnits` output. */
export function linkBaseUnits(amount: string | undefined, decimals: number): string | undefined {
  if (!amount) return undefined
  try {
    return parseUnits(amount, decimals).toString()
  } catch {
    return undefined
  }
}

/** The threshold in dollars: the fee token is a dollar stablecoin. */
export const ticketThresholdLabel = (threshold: string, decimals: number) =>
  `$${formatUnits(BigInt(threshold), decimals)}`
