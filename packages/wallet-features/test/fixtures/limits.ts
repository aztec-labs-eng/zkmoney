/** The limits a withdrawal is held to, named once so a test writes its amounts from them. */
import { parseUnits } from "viem"
import { DEFAULT_DECIMALS, PUBLIC_TX_LIMIT_USD } from "@obsidion/core/constants"

/** Each limit in the base units of a token with `decimals`. */
export function limitsIn(decimals: number) {
  const published = parseUnits(String(PUBLIC_TX_LIMIT_USD), decimals)
  const networkMax = (published * 11n) / 10n
  return {
    published,
    /**
     * The most one withdrawal message carries. It is a test input, not a deployment's value: an
     * amount a user can type, over the published limit as a portal's cap is.
     */
    networkMax,
    /** A verified tier's limit, a test input with room for several messages at the maximum. */
    tier: networkMax * 5n,
    /** The smallest amount a user can type, many base units. */
    cent: parseUnits("0.01", decimals),
  }
}

export const {
  published: PUBLISHED_LIMIT,
  networkMax: NETWORK_MAX,
  tier: TIER_LIMIT,
  cent: CENT,
} = limitsIn(DEFAULT_DECIMALS)
