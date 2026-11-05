import type { HoldingFeature } from "@obsidion/core/oxide"
import { adapters } from "@oxide/l1-contracts/multi_step/index.js"
import { encodePacked, erc20Abi, getAddress, parseAbi } from "viem"
import type { Address, PublicClient } from "viem"
import { readTokenPrice } from "../../tip/tipQuote.js"
import { requireAdapter, type ConversionAdapter } from "../conversion.js"
import { bufferedMinOut } from "../moveQuote.js"
import { EXIT_POOL_FEE, psmConversion, readLitePsm, UNISWAP_V3_QUOTER } from "./psm.js"

/** The most a swap may fall below the feed's price: oxide's `SwapEscrow.ETH_MAX_SLIPPAGE_BPS`. */
export const FEED_SLIPPAGE_BPS = 200n

const quoterAbi = parseAbi([
  "function quoteExactInput(bytes path, uint256 amountIn) view returns (uint256 amountOut, uint160[] sqrtPriceX96AfterList, uint32[] initializedTicksCrossedList, uint256 gasEstimate)",
])

export interface Hop {
  fee: number
  tokenOut: Address
}

/** A path has a hop at least, as the step builder requires. */
export type Hops = readonly [...Hop[], Hop]

export interface Path {
  tokenIn: Address
  hops: Hops
}

/** The pool hops of the holding's `path`, from `from` to its token. */
export function swapHops(path: string, token: Address): Hops {
  const parts = path.split(":")
  return parts
    .filter((_, i) => i % 2 === 0)
    .map((fee, i) => ({
      fee: Number(fee),
      tokenOut: getAddress(i * 2 + 1 < parts.length ? parts[i * 2 + 1]! : token),
    })) as [...Hop[], Hop]
}

export const reversed = (path: Path): Path => {
  const tokens = [path.tokenIn, ...path.hops.map((hop) => hop.tokenOut)].reverse()
  const fees = path.hops.map((hop) => hop.fee).reverse()
  const hops = fees.map((fee, i) => ({ fee, tokenOut: tokens[i + 1]! })) as [...Hop[], Hop]
  return { tokenIn: tokens[0]!, hops }
}

/** What `amount` of `path`'s first token buys along it now. */
export async function quoteExactInput(
  client: Pick<PublicClient, "readContract">,
  { tokenIn, hops }: Path,
  amount: bigint,
): Promise<bigint> {
  const packed = encodePacked(
    ["address", ...hops.flatMap(() => ["uint24", "address"] as const)],
    [tokenIn, ...hops.flatMap((hop) => [hop.fee, hop.tokenOut] as const)],
  )
  const [out] = await client.readContract({
    address: UNISWAP_V3_QUOTER,
    abi: quoterAbi,
    functionName: "quoteExactInput",
    args: [packed, amount],
  })
  return out
}

/** `atFeed` less {@link FEED_SLIPPAGE_BPS}; throws when the pool's `quoted` is under it. */
export function feedBound(quoted: bigint, atFeed: bigint): bigint {
  const minOut = bufferedMinOut(atFeed, FEED_SLIPPAGE_BPS)
  if (quoted < minOut) throw new FeedBoundError(quoted, minOut)
  return minOut
}

/** The spot holding's feed and path, which the conversion needs. */
function swapTerms(holding: HoldingFeature): { feed: Address; path: string } {
  if (holding.kind !== "spot") throw new Error("a swap converts into a spot holding only")
  if (holding.feed === undefined) throw new Error("the holding names no priceFeed")
  if (holding.pair.path === undefined) throw new Error("the holding names no path")
  return { feed: getAddress(holding.feed), path: holding.pair.path }
}

/**
 * A spot holding priced by a USD feed, from Main's DAI. In: the PSM's USDC, swapped along the
 * holding's `path` to the token. Out: back along it, then to DAI. Each swap's `minOut` is the
 * feed's price less {@link FEED_SLIPPAGE_BPS}.
 */
export const uniswapV3Conversion: ConversionAdapter = {
  kind: "UniswapV3",
  async bind(client, feature, chainId, holding) {
    const { feed, path } = swapTerms(holding)
    const token = getAddress(holding.held.underlying)
    const [psm, psmLeg, decimals] = await Promise.all([
      readLitePsm(client),
      psmConversion.bind(client, feature, chainId, holding),
      client.readContract({ address: token, abi: erc20Abi, functionName: "decimals" }),
    ])
    const { uniswapV3 } = adapters({
      chainId,
      configs: { uniswapV3: { address: requireAdapter(feature, "uniswapV3") } },
    })
    const into: Path = { tokenIn: psm.gem, hops: swapHops(path, token) }
    const back = reversed(into)
    const paths = {
      in: into,
      out: { ...back, hops: [...back.hops, { fee: EXIT_POOL_FEE, tokenOut: psm.stable }] as const },
    }
    const unit = 10n ** BigInt(decimals)
    const swap = (path: Path, amount: bigint) => quoteExactInput(client, path, amount)
    const usdPerToken = async () =>
      (await readTokenPrice(client, { kind: "feed", feed, decimals })).usdPerToken
    const quotes = {
      async in(amount: bigint) {
        const [usdc, price] = await Promise.all([psmLeg.quote("in", amount), usdPerToken()])
        const out = await swap(paths.in, usdc.out)
        const minOut = feedBound(out, (usdc.out * psm.scale * unit) / price)
        const value = (out * price) / unit
        return { out, fee: amount > value ? amount - value : 0n, minOut }
      },
      async out(amount: bigint) {
        const [out, price] = await Promise.all([swap(paths.out, amount), usdPerToken()])
        const minOut = feedBound(out, (amount * price) / unit)
        const worth = (out * unit) / price
        return { out, fee: amount > worth ? amount - worth : 0n, minOut }
      },
    }
    // The PSM sells at its fixed rate, so the swap's floor bounds the whole leg in.
    const legs = {
      in: (minOut: bigint) => [
        ...psmLeg.steps("in", 1n),
        uniswapV3.exactIn({ path: paths.in, minOut }),
      ],
      out: (minOut: bigint) => [uniswapV3.exactIn({ path: paths.out, minOut })],
    }
    return {
      steps: (direction, minOut) => legs[direction](minOut),
      quote: (direction, amount) => quotes[direction](amount),
    }
  },
}

/** The pool pays less than the feed's bound: the route would revert. */
export class FeedBoundError extends RangeError {
  constructor(readonly quoted: bigint, readonly minOut: bigint) {
    super(`the pool pays ${quoted}, under the feed's bound ${minOut}`)
    this.name = "FeedBoundError"
  }
}
