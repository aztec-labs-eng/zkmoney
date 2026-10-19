import type { Address } from "viem"
import type { SourceChain } from "./chains"

export type TokenSymbol = "USDC" | "USDT" | "DAI"

export const TOKENS: readonly TokenSymbol[] = ["USDC", "USDT", "DAI"]

export const TOKEN_DECIMALS: Record<TokenSymbol, number> = {
  USDC: 6,
  USDT: 6,
  DAI: 18,
}

/** The token's address on `chain`, or undefined when the chain does not carry it. */
export function tokenAddress(chain: SourceChain, token: TokenSymbol): Address | undefined {
  switch (token) {
    case "USDC":
      return chain.usdc
    case "USDT":
      return chain.usdt
    case "DAI":
      return chain.dai
  }
}
