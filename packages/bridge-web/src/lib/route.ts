import { ETHEREUM_CHAIN_ID, type SourceChain } from "../config/chains"
import { tokenAddress, TOKENS, type TokenSymbol } from "../config/tokens"

/**
 * Which rail moves `token` from `chain` to Ethereum. CCTP carries USDC only, and zk.money swaps
 * USDC to DAI on entry anyway, so off Ethereum the page offers USDC alone. On Ethereum the deposit
 * is a direct transfer of any of the three.
 */
export type Rail = "direct" | "cctp"

export function railFor(chain: SourceChain, token: TokenSymbol): Rail | null {
  if (tokenAddress(chain, token) === undefined) return null
  if (chain.id === ETHEREUM_CHAIN_ID) return "direct"
  if (token === "USDC" && chain.cctpDomain !== undefined) return "cctp"
  return null
}

/** Tokens the pill offers for `chain`: the ones a rail exists for, USDC first. */
export function offeredTokens(chain: SourceChain): TokenSymbol[] {
  return TOKENS.filter((t) => railFor(chain, t) !== null)
}

export const RAIL_LABEL: Record<Rail, string> = {
  direct: "Direct deposit on Ethereum",
  cctp: "Circle CCTP",
}

/** Typical wall-clock from send to funds on Ethereum. */
export const RAIL_ETA: Record<Rail, string> = {
  direct: "one Ethereum block",
  cctp: "about a minute",
}
