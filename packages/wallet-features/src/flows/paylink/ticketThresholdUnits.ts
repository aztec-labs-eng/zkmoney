import { formatUnits, parseUnits } from "viem"

export function linkBaseUnits(amount: string | undefined, decimals: number): string | undefined {
  if (!amount) return undefined
  try {
    return parseUnits(amount, decimals).toString()
  } catch {
    return undefined
  }
}

export const ticketThresholdLabel = (threshold: string, decimals: number) =>
  `$${formatUnits(BigInt(threshold), decimals)}`
