import { Network } from "@obsidion/core/constants"
import { encodePacked, type Address, type Hex, type PublicClient } from "viem"

/** Canonical Ethereum mainnet contracts used by Oxide's swap-on-withdraw routes. */
export const SWAP_ON_WITHDRAW_MAINNET_ADDRESSES = {
  dai: "0x6B175474E89094C44Da98b954EedeAC495271d0F" as Address,
  usdc: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48" as Address,
  usdt: "0xdAC17F958D2ee523a2206206994597C13D831ec7" as Address,
  weth: "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2" as Address,
  quoterV2: "0x61fFE014bA17989E743c5F6cB21bF9697530B21e" as Address,
} as const

export const SWAP_ON_WITHDRAW_POOL_FEES = {
  daiUsdc: 100,
  usdcUsdt: 100,
  usdcWeth: 500,
} as const

export const SWAP_ON_WITHDRAW_OUTPUTS = ["USDC", "USDT", "ETH"] as const
export type SwapOnWithdrawOutput = (typeof SWAP_ON_WITHDRAW_OUTPUTS)[number]

export interface SwapOnWithdrawQuote {
  /** Exact output in the selected asset's smallest unit. */
  amountOut: bigint
  /** Decimal exponent for formatting `amountOut`; ETH is quoted as the WETH amount Oxide unwraps 1:1. */
  decimals: 6 | 18
}

const QUOTER_V2_ABI = [
  {
    type: "function",
    name: "quoteExactInput",
    stateMutability: "nonpayable",
    inputs: [
      { name: "path", type: "bytes" },
      { name: "amountIn", type: "uint256" },
    ],
    outputs: [
      { name: "amountOut", type: "uint256" },
      { name: "sqrtPriceX96AfterList", type: "uint160[]" },
      { name: "initializedTicksCrossedList", type: "uint32[]" },
      { name: "gasEstimate", type: "uint256" },
    ],
  },
] as const

const ROUTES: Record<SwapOnWithdrawOutput, { path: Hex; decimals: 6 | 18 }> = {
  USDC: {
    path: encodePacked(
      ["address", "uint24", "address"],
      [
        SWAP_ON_WITHDRAW_MAINNET_ADDRESSES.dai,
        SWAP_ON_WITHDRAW_POOL_FEES.daiUsdc,
        SWAP_ON_WITHDRAW_MAINNET_ADDRESSES.usdc,
      ],
    ),
    decimals: 6,
  },
  USDT: {
    path: encodePacked(
      ["address", "uint24", "address", "uint24", "address"],
      [
        SWAP_ON_WITHDRAW_MAINNET_ADDRESSES.dai,
        SWAP_ON_WITHDRAW_POOL_FEES.daiUsdc,
        SWAP_ON_WITHDRAW_MAINNET_ADDRESSES.usdc,
        SWAP_ON_WITHDRAW_POOL_FEES.usdcUsdt,
        SWAP_ON_WITHDRAW_MAINNET_ADDRESSES.usdt,
      ],
    ),
    decimals: 6,
  },
  ETH: {
    path: encodePacked(
      ["address", "uint24", "address", "uint24", "address"],
      [
        SWAP_ON_WITHDRAW_MAINNET_ADDRESSES.dai,
        SWAP_ON_WITHDRAW_POOL_FEES.daiUsdc,
        SWAP_ON_WITHDRAW_MAINNET_ADDRESSES.usdc,
        SWAP_ON_WITHDRAW_POOL_FEES.usdcWeth,
        SWAP_ON_WITHDRAW_MAINNET_ADDRESSES.weth,
      ],
    ),
    decimals: 18,
  },
}

/** Exact Uniswap V3 path bytes used by Oxide's swap escrow for the selected output. */
export function swapOnWithdrawPath(output: SwapOnWithdrawOutput): Hex {
  return ROUTES[output].path
}

/**
 * Read-only L1 quote seam for Oxide's planned swap-on-withdraw routes.
 *
 * QuoterV2's methods are intentionally non-view, so this uses `simulateContract`: it executes the
 * path as an `eth_call` and returns the simulated amount without submitting a transaction.
 */
export class SwapOnWithdrawQuoteReader {
  constructor(
    private readonly publicClient: PublicClient,
    private readonly network: Network,
  ) {}

  async quoteExactInput(
    output: SwapOnWithdrawOutput,
    amountInAtomic: bigint,
  ): Promise<SwapOnWithdrawQuote> {
    if (this.network !== Network.MAINNET) {
      throw new Error("Swap-on-withdraw estimates are available on mainnet only")
    }
    if (amountInAtomic <= 0n) {
      throw new RangeError("Swap quote input must be greater than zero")
    }

    const route = ROUTES[output]
    const simulation = await this.publicClient.simulateContract({
      address: SWAP_ON_WITHDRAW_MAINNET_ADDRESSES.quoterV2,
      abi: QUOTER_V2_ABI,
      functionName: "quoteExactInput",
      args: [route.path, amountInAtomic],
    })
    const result: unknown = simulation.result
    if (!Array.isArray(result) || result.length !== 4 || typeof result[0] !== "bigint") {
      throw new Error("QuoterV2 returned a malformed quote")
    }

    return { amountOut: result[0], decimals: route.decimals }
  }
}
