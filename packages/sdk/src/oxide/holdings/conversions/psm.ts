import { adapters } from "@oxide/l1-contracts/multi_step/index.js"
import type { Step } from "@oxide/l1-contracts/multi_step/index.js"
import { parseAbi } from "viem"
import type { Address } from "viem"
import { requireAdapter } from "../conversion.js"
import type { ConversionAdapter, ConversionClient } from "../conversion.js"
import { bufferedMinOut } from "../moveQuote.js"

/** Maker's DAI–USDC LitePSM on mainnet. */
export const LITE_PSM: Address = "0xf6e72Db5454dd049d0788e411b06CfAF16853042"
/** Uniswap's QuoterV2 on mainnet. */
export const UNISWAP_V3_QUOTER: Address = "0x61fFE014bA17989E743c5F6cB21bF9697530B21e"
/** The USDC–DAI pool's fee, 0.01%. */
export const EXIT_POOL_FEE = 100
/** The swap back runs after the proof lands, hours after its quote. */
export const EXIT_BUFFER_BPS = 50n

const WAD = 10n ** 18n

const psmAbi = parseAbi([
  "function dai() view returns (address)",
  "function gem() view returns (address)",
  "function tout() view returns (uint256)",
  "function to18ConversionFactor() view returns (uint256)",
])

const quoterAbi = parseAbi([
  "function quoteExactInputSingle((address tokenIn, address tokenOut, uint256 amountIn, uint24 fee, uint160 sqrtPriceLimitX96) params) view returns (uint256 amountOut, uint160 sqrtPriceX96After, uint32 initializedTicksCrossed, uint256 gasEstimate)",
])

export interface Psm {
  address: Address
  stable: Address
  gem: Address
  /** Gem units to 18 decimals. */
  scale: bigint
}

/** The leg from the PSM's gem back to its stable token. */
interface ExitLeg {
  step(minOut: bigint): Step
  quote(amount: bigint): Promise<bigint>
}

/** The exit through Uniswap, while oxide has no `sellGem` step. */
function uniswapExit(client: ConversionClient, uniswapV3: UniswapV3Steps, psm: Psm): ExitLeg {
  const path = { tokenIn: psm.gem, hops: [{ fee: EXIT_POOL_FEE, tokenOut: psm.stable }] } as const
  return {
    step: (minOut) => uniswapV3.exactIn({ path, minOut }),
    async quote(amount) {
      const [out] = await client.readContract({
        address: UNISWAP_V3_QUOTER,
        abi: quoterAbi,
        functionName: "quoteExactInputSingle",
        args: [
          {
            tokenIn: psm.gem,
            tokenOut: psm.stable,
            amountIn: amount,
            fee: EXIT_POOL_FEE,
            sqrtPriceLimitX96: 0n,
          },
        ],
      })
      return out
    },
  }
}

type UniswapV3Steps = ReturnType<typeof bindAdapters>["uniswapV3"]

const bindAdapters = (chainId: bigint, makerPsm: Address, uniswapV3: Address) =>
  adapters({
    chainId,
    configs: { makerPsm: { address: makerPsm }, uniswapV3: { address: uniswapV3 } },
  })

/** The LitePSM's tokens. */
export async function readLitePsm(client: ConversionClient): Promise<Psm> {
  const read = <F extends "dai" | "gem" | "to18ConversionFactor">(functionName: F) =>
    client.readContract({ address: LITE_PSM, abi: psmAbi, functionName })
  const [stable, gem, scale] = await Promise.all([
    read("dai"),
    read("gem"),
    read("to18ConversionFactor"),
  ])
  return { address: LITE_PSM, stable, gem, scale }
}

/**
 * A vault of the PSM's gem, from Main's DAI. In: the PSM sells USDC for DAI at its `tout`. Out: the
 * gem goes back through `exit`.
 */
export const psmConversion: ConversionAdapter = {
  kind: "Psm",
  async bind(client, feature, chainId) {
    const steps = bindAdapters(
      chainId,
      requireAdapter(feature, "makerPsm"),
      requireAdapter(feature, "uniswapV3"),
    )
    const psm = await readLitePsm(client)
    const { scale } = psm
    const exit = uniswapExit(client, steps.uniswapV3, psm)
    const legs = {
      in: (minOut: bigint) => [steps.makerPsm.buyGem({ psm, minOut })],
      out: (minOut: bigint) => [exit.step(minOut)],
    }
    const quotes = {
      // The adapter's own arithmetic: it buys exactly this, so the floor is the quote.
      async in(amount: bigint) {
        const tout = await client.readContract({
          address: LITE_PSM,
          abi: psmAbi,
          functionName: "tout",
        })
        const out = (amount * WAD) / (scale * (WAD + tout))
        return { out, fee: amount - out * scale, minOut: out }
      },
      async out(amount: bigint) {
        const out = await exit.quote(amount)
        const fee = amount - out / scale
        return { out, fee: fee > 0n ? fee : 0n, minOut: bufferedMinOut(out, EXIT_BUFFER_BPS) }
      },
    }
    return {
      steps: (direction, minOut) => legs[direction](minOut),
      quote: (direction, amount) => quotes[direction](amount),
    }
  },
}
