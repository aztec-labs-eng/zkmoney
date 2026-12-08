import { formatUnits } from "viem"
import { verifiedDepositLimit, type SipaDeposit } from "@obsidion/front-core/headless"
import { formatPublicLimit } from "../../limits/publicLimitWords"

/** What a recorded deposit's can't-be-swept copy measures it against. */
export interface DepositCeiling {
  /** The most one deposit credits, base units of the row's token; undefined until read. */
  cap: bigint | undefined
  /** The limit as a `$` figure, where it is not the published one. */
  limit?: string
}

/** What a verified deposit's ceiling reads: its tier's limit. */
export interface VerifiedCeilingReads {
  tierLimit: bigint | undefined
}

/**
 * A verified deposit's own ceiling, its `verifiedDepositLimit`, else the row's cap. `decimals` are
 * the row token's. Undefined until `rowCap` is read for a plain deposit, and until `verified` and
 * `decimals` are read for a verified one.
 */
export function selectDepositCeiling(
  record: Pick<SipaDeposit, "verified">,
  rowCap: bigint | undefined,
  decimals: number | undefined,
  verified: VerifiedCeilingReads | undefined,
): DepositCeiling {
  if (!record.verified) return { cap: rowCap }
  const cap = verified && verifiedDepositLimit(record.verified, verified.tierLimit)
  if (cap === undefined || decimals === undefined) return { cap: undefined }
  return { cap, limit: formatPublicLimit(formatUnits(cap, decimals)) }
}
