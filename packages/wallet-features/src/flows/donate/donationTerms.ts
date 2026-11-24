/** What one donation may be: the fee its burn pays on top and the most it lands. */
import { directQuote, type ExecutorTerms, type QueryState } from "@obsidion/front-core/headless"
import { donationMaxAtomic } from "../../donate/donationAmounts"
import { withdrawalMaxAtomic } from "../../limits/withdrawalLimit"

/** Any balance: the limit alone bounds a donation. */
const UNBOUNDED = 2n ** 128n

export interface DonationTerms {
  /** The fee from the direct withdrawal quote; undefined until priced. */
  feeAtomic: bigint | undefined
  /** The withdrawal limit less the fee, in whole dollars; undefined until both are read. */
  maxAtomic: bigint | undefined
}

export function selectDonationTerms(
  executor: QueryState<ExecutorTerms>,
  txAmountCap: bigint | undefined,
  decimals: number,
): DonationTerms {
  const feeAtomic = directQuote(executor, 0n, undefined).fee?.floorAtomic
  const limitAtomic = withdrawalMaxAtomic(UNBOUNDED, txAmountCap, decimals)
  return { feeAtomic, maxAtomic: donationMaxAtomic(limitAtomic, feeAtomic, decimals) }
}
