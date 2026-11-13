import { WalletError } from "@obsidion/core/errors"
import { UNBOUNDED, adapters } from "@oxide/l1-contracts/multi_step/index.js"
import type { UniswapV3Hop, UniswapV3Path } from "@oxide/l1-contracts/multi_step/index.js"
import { erc20Abi, isAddressEqual } from "viem"
import type { Address } from "viem"
import { quoteStep } from "../conversion.js"
import type { ConversionAdapter, ConversionQuote } from "../conversion.js"
import { executorAdapter } from "../holdingDeployment.js"
import { bufferedMinOut } from "../moveQuote.js"
import { readAssetUsd } from "../price.js"
import { PSM_MAINNET, readLitePsm } from "./psm.js"

/**
 * A spot asset from a DAI base. In: the PSM sells USDC for DAI, then Uniswap V3 swaps the USDC
 * along the holding's path. Out: one swap along the path reversed, then through the USDC–DAI pool.
 * Each leg is quoted by simulating its step, and refused under the asset's price less its slippage.
 */
export const uniswapV3Conversion: ConversionAdapter = {
  kind: "UniswapV3",
  async bind(client, deployment, executor) {
    const { spot, held } = deployment
    const last = spot?.path.at(-1)
    if (!spot || !last) {
      throw new WalletError("holding.unsupported", `${held.token} has no swap path`)
    }
    if (!isAddressEqual(last.token, held.token)) {
      throw new WalletError(
        "move.routeMismatch",
        `the swap path pays ${last.token}, not ${held.token}`,
      )
    }
    const [{ psm }, decimals] = await Promise.all([
      readLitePsm(client, { stable: deployment.base.token }),
      client.readContract({ address: held.token, abi: erc20Abi, functionName: "decimals" }),
    ])
    const { makerPsm, uniswapV3 } = adapters({
      chainId: deployment.chainId,
      configs: {
        makerPsm: { address: executorAdapter(executor, "makerPsm") },
        uniswapV3: { address: executorAdapter(executor, "uniswapV3") },
      },
    })
    const hop = (fee: number, tokenOut: Address): UniswapV3Hop => ({ fee, tokenOut })
    const buy: UniswapV3Path = {
      tokenIn: psm.gem,
      hops: [...spot.path.slice(0, -1).map((h) => hop(h.fee, h.token)), hop(last.fee, last.token)],
    }
    // Moving out, each pool pays the token before it on the path.
    const back = spot.path.map((h, i) => hop(h.fee, i === 0 ? psm.gem : spot.path[i - 1]!.token))
    const sell: UniswapV3Path = {
      tokenIn: held.token,
      hops: [...back.reverse(), hop(PSM_MAINNET.exitPoolFee, psm.stable)],
    }
    // The swap's bound protects the route, and the PSM pays exactly what it is quoted.
    const legs = {
      in: (minOut: bigint) => [
        makerPsm.buyGem({ psm, minOut: UNBOUNDED }),
        uniswapV3.exactIn({ path: buy, minOut }),
      ],
      out: (minOut: bigint) => [uniswapV3.exactIn({ path: sell, minOut })],
    }
    const usdPerAsset = async () => (await readAssetUsd(client, spot.price, decimals)).usdPerToken
    const unit = 10n ** BigInt(decimals)
    const bound = (quoted: bigint, atPrice: bigint) =>
      boundedQuote(quoted, atPrice, spot.maxSlippageBps)
    const quotes = {
      async in(amount: bigint): Promise<ConversionQuote> {
        const [gem, price] = await Promise.all([
          quoteStep(client, makerPsm.buyGem({ psm, minOut: UNBOUNDED }), amount),
          usdPerAsset(),
        ])
        const out = await quoteStep(client, uniswapV3.exactIn({ path: buy, minOut: 0n }), gem)
        const minOut = bound(out, (amount * unit) / price)
        return { out, fee: shortfall(amount, (out * price) / unit), minOut }
      },
      async out(amount: bigint): Promise<ConversionQuote> {
        const [out, price] = await Promise.all([
          quoteStep(client, uniswapV3.exactIn({ path: sell, minOut: 0n }), amount),
          usdPerAsset(),
        ])
        const minOut = bound(out, (amount * price) / unit)
        return { out, fee: shortfall(amount, (out * unit) / price), minOut }
      },
    }
    return {
      leg: { stable: psm.gem, path: spot.path },
      steps: (direction, minOut) => legs[direction](minOut),
      quote: (direction, amount) => quotes[direction](amount),
    }
  },
}

const shortfall = (amount: bigint, worth: bigint) => (amount > worth ? amount - worth : 0n)

/**
 * `atPrice` less `maxSlippageBps`: the least a swap may pay. Throws `move.poolOffPrice` when the
 * pool's `quoted` is already under it, before anything is burned.
 */
function boundedQuote(quoted: bigint, atPrice: bigint, maxSlippageBps: bigint): bigint {
  const bound = bufferedMinOut(atPrice, maxSlippageBps)
  if (quoted < bound) {
    throw new WalletError("move.poolOffPrice", `the pool pays ${quoted}, under ${bound}`, {
      data: { quoted: quoted.toString(), bound: bound.toString() },
    })
  }
  return bound
}
