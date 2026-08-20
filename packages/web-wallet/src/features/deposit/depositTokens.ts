/**
 * The tokens a deposit can be sent in. The manifest `token` (the portal's underlying, DAI on
 * mainnet) works everywhere; on mainnet the pool additionally accepts USDC and USDT and swaps them
 * into DAI through the Curve 3pool (`Pool.sol`'s `chainid == 1` route — pinned addresses below
 * mirror the contract's). Any other token, or these on any other chain, hard-reverts
 * `Pool__NoPortalForToken`, so the picker only offers what the pool takes.
 */
import { L1_CHAIN_ID } from "@obsidion/core/constants"
import type { Address } from "viem"

export interface DepositTokenOption {
  address: Address
  symbol: string
  decimals: number
}

/**
 * Every token the mainnet pool accepts, pinned as in Pool.sol: DAI deposits directly through its
 * portal; USDC/USDT are swapped into DAI. DAI is normally also the manifest token — the options
 * builder dedupes by address, so it is listed here for completeness, not as a second source.
 */
export const MAINNET_DEPOSIT_TOKENS: DepositTokenOption[] = [
  { address: "0x6B175474E89094C44Da98b954EedeAC495271d0F", symbol: "DAI", decimals: 18 },
  { address: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", symbol: "USDC", decimals: 6 },
  { address: "0xdAC17F958D2ee523a2206206994597C13D831ec7", symbol: "USDT", decimals: 6 },
]

/**
 * The manifest token first (the default), plus the rest of the mainnet list where the pool takes it.
 *
 * No staging/Sepolia list: the staging pool registers a portal for the manifest token ONLY (its
 * `$portalFor` holds nothing else), and the swap route is compiled to mainnet — so any other token
 * deposited there strands until `recoverERC20`. A Sepolia entry belongs here only after oxide
 * registers portals for the tokens and adds them to the resolver's watch list.
 */
export function depositTokenOptions(
  l1ChainId: number,
  manifestToken: DepositTokenOption,
): DepositTokenOption[] {
  if (l1ChainId !== L1_CHAIN_ID.MAINNET) return [manifestToken]
  return [
    manifestToken,
    ...MAINNET_DEPOSIT_TOKENS.filter(
      (t) => t.address.toLowerCase() !== manifestToken.address.toLowerCase(),
    ),
  ]
}

/**
 * A sent amount normalized into the fee token's decimals for comparisons against the
 * DAI-denominated deposit fee (mainnet stables swap ~1:1). Identity when decimals match.
 */
export function normalizeToFeeUnits(
  amount: bigint,
  sentDecimals: number,
  feeDecimals: number,
): bigint {
  return amount * 10n ** BigInt(Math.max(feeDecimals - sentDecimals, 0))
}
