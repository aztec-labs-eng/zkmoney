import { formatUnits } from "viem"
import {
  verifiedDepositCeiling,
  verifiedDepositLimit,
  type SipaDeposit,
} from "@obsidion/front-core/headless"
import { formatPublicLimit } from "../../limits/publicLimitWords"

/** What a recorded deposit's can't-be-swept copy measures it against. */
export interface DepositCeiling {
  /** The most one deposit credits, base units of the row's token; undefined until read. */
  cap: bigint | undefined
  /** The limit as a `$` figure, where it is not the published one. */
  limit?: string
}

/** What a verified deposit's ceiling reads: its tier's limit, and its portal's `MAX_PARTS()`. */
export interface VerifiedCeilingReads {
  tierLimit: bigint | undefined
  maxParts: bigint
}

/**
 * A verified deposit's own ceiling, `verifiedDepositCeiling` of its `verifiedDepositLimit`, else
 * the row's cap. `decimals` are the row token's. Undefined until `rowCap`, `verified` and, for a
 * verified deposit, `decimals` are read.
 */
export function selectDepositCeiling(
  record: Pick<SipaDeposit, "verified">,
  rowCap: bigint | undefined,
  decimals: number | undefined,
  verified: VerifiedCeilingReads | undefined,
): DepositCeiling {
  if (!record.verified) return { cap: rowCap }
  const limit = verified && verifiedDepositLimit(record.verified, verified.tierLimit)
  if (rowCap === undefined || !verified || limit === undefined || decimals === undefined)
    return { cap: undefined }
  const cap = verifiedDepositCeiling(limit, verified.maxParts, rowCap)
  return { cap, limit: formatPublicLimit(formatUnits(cap, decimals)) }
}
