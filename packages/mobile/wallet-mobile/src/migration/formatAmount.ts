import { formatUnits } from "viem"

/**
 * Raw base-units record amount → token-scaled display string (R13: the record stores raw
 * in-realm exit results; formatting happens once, here at the UI boundary). Fail-soft to
 * the input so a malformed persisted value still renders something.
 */
export function formatMigrationAmount(raw: string | undefined, decimals: number): string {
  if (!raw) return ""
  try {
    return formatUnits(BigInt(raw), decimals)
  } catch {
    return raw
  }
}
