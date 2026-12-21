import { WalletError } from "@obsidion/core/errors"
import type { MultiStepExecutor, SwapHop } from "@obsidion/core/oxide"
import { UNBOUNDED, adapters } from "@obsidion/l1-contracts/multi_step/index.js"
import type { UniswapV3Hop, UniswapV3Path } from "@obsidion/l1-contracts/multi_step/index.js"
import { getAddress, isAddressEqual } from "viem"
import type { Address } from "viem"
import { quoteStep } from "../conversion.js"
import type { BoundConversion, ConversionClient } from "../conversion.js"
import { executorAdapter } from "../holdingDeployment.js"
import type { HoldingDeployment } from "../holdingDeployment.js"
import { bufferedMinOut } from "../moveQuote.js"
import { PSM_MAINNET, readLitePsm } from "./psm.js"

/** The swap a spot asset is traded through: its pools, and how far a floor sits under a quote. */
export interface UniswapV3Trade {
  /** From the asset's token to the PSM's gem: each pool's fee and the token it pays. */
  path: readonly SwapHop[]
  maxSlippageBps: number
}

const hop = ({ fee, token }: SwapHop): UniswapV3Hop => ({ fee, tokenOut: getAddress(token) })

const pathFrom = (tokenIn: Address, hops: readonly UniswapV3Hop[]): UniswapV3Path => {
  const [last, ...earlier] = [...hops].reverse()
  if (!last) throw new WalletError("holding.unsupported", `${tokenIn} has no swap path`)
  return { tokenIn, hops: [...earlier.reverse(), last] }
}

/** `path` run backward: from the token its last pool pays to `from`, through the same pools. */
function reversed(from: Address, path: readonly SwapHop[]): UniswapV3Path {
  const tokens = [from, ...path.map(({ token }) => getAddress(token))]
  const back = path.map(({ fee }, i) => ({ fee, tokenOut: tokens[i] as Address })).reverse()
  return pathFrom(tokens.at(-1) as Address, back)
}

/**
 * A spot asset traded from a DAI base. In: Maker's PSM sells its gem for DAI, then Uniswap V3
 * swaps the gem to the asset along the trade's path, backward. Out: one swap along the path, then
 * through the gem's pool with DAI. Each leg is quoted by simulating its steps, and its floor is
 * the quote less the trade's slippage. Throws `move.routeMismatch` when the path does not end in
 * the PSM's gem.
 */
export async function bindUniswapV3(
  client: ConversionClient,
  deployment: HoldingDeployment,
  executor: MultiStepExecutor,
  trade: UniswapV3Trade,
): Promise<BoundConversion> {
  const asset = deployment.held.token
  const { psm } = await readLitePsm(client, deployment.base.token)
  const gem = trade.path.at(-1)?.token
  if (!gem || !isAddressEqual(getAddress(gem), psm.gem)) {
    throw new WalletError(
      "move.routeMismatch",
      `the swap path pays ${String(gem)}, not the PSM's ${psm.gem}`,
    )
  }
  const { makerPsm, uniswapV3 } = adapters({
    chainId: deployment.chainId,
    configs: {
      makerPsm: { address: executorAdapter(executor, "makerPsm") },
      uniswapV3: { address: executorAdapter(executor, "uniswapV3") },
    },
  })
  const buy = reversed(asset, trade.path)
  const sell = pathFrom(asset, [
    ...trade.path.map(hop),
    { fee: PSM_MAINNET.exitPoolFee, tokenOut: psm.stable },
  ])
  // The PSM pays exactly what it is quoted, so the swap after it bounds the route.
  const toGem = makerPsm.buyGem({ psm, minOut: UNBOUNDED })
  const legs = {
    in: (minOut: bigint) => [toGem, uniswapV3.exactIn({ path: buy, minOut })],
    out: (minOut: bigint) => [uniswapV3.exactIn({ path: sell, minOut })],
  }
  const floor = (out: bigint) => bufferedMinOut(out, BigInt(trade.maxSlippageBps))
  const quotes = {
    async in(amount: bigint) {
      const bought = await quoteStep(client, toGem, amount)
      const out = await quoteStep(client, uniswapV3.exactIn({ path: buy, minOut: 0n }), bought)
      return { out, fee: 0n, minOut: floor(out) }
    },
    async out(amount: bigint) {
      const out = await quoteStep(client, uniswapV3.exactIn({ path: sell, minOut: 0n }), amount)
      return { out, fee: 0n, minOut: floor(out) }
    },
  }
  return {
    steps: (direction, minOut) => legs[direction](minOut),
    quote: (direction, amount) => quotes[direction](amount),
  }
}
