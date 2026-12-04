import { verifiedDepositLimit, type SipaDeposit } from "@obsidion/front-core/headless"
import { selectVerifiedLimitFigure } from "./depositScreenView"
import type { VerifiedDeposit } from "./useVerifiedDeposit"

/** What a deposit's can't-be-swept copy measures it against. */
export interface DepositCeiling {
  /** The most one deposit takes, raw units of its coin; undefined until read. */
  cap: bigint | undefined
  /** The decimals of `cap`, where the pinned table does not name the deposit's coin. */
  decimals?: number
  /** The limit as a `$` figure, where it is not the published one. */
  limit?: string
}

/** A verified deposit's own limit, else the pinned row's cap. */
export function selectDepositCeiling(
  record: Pick<SipaDeposit, "verified">,
  rowCap: bigint | undefined,
  verified: Pick<VerifiedDeposit, "coin" | "limit"> | undefined,
): DepositCeiling {
  if (!record.verified) return { cap: rowCap }
  if (!verified) return { cap: undefined }
  const limit = verifiedDepositLimit(record.verified, verified.limit) ?? verified.limit
  const { decimals } = verified.coin
  return { cap: limit, decimals, limit: selectVerifiedLimitFigure({ limit }, decimals) }
}
