// A spot asset's trade runs on its deployment's `MultiStepExecutor` as a vault's move does: a buy
// is a move in from its base's bridge, a sale a move out to it, with a swap for a conversion and
// no terms step.
import type { SpotHolding, SpotTrade } from "@obsidion/core/oxide"
import { WalletError } from "@obsidion/core/errors"
import { getAddress } from "viem"
import type { PublicClient } from "viem"
import { ethUsdFeedOf } from "../tip/tipQuote.js"
import type { EthUsdSource, TipTokenPrice } from "../tip/tipQuote.js"
import type { MoveDirection } from "./conversion.js"
import { bindUniswapV3 } from "./conversions/uniswapV3.js"
import { executorAdapter } from "./holdingDeployment.js"
import type { HoldingDeployment, HoldingRoute } from "./holdingDeployment.js"
import { NO_TERMS } from "./terms/none.js"

/** A spot holding the profile names a trade for. */
export type TradedSpotHolding = SpotHolding & { trade: SpotTrade }

/** `holding`'s deployment on chain `chainId`: the asset is its own bridge's token. */
export function spotDeployment(holding: TradedSpotHolding, chainId: bigint): HoldingDeployment {
  const { held, trade } = holding
  const token = getAddress(held.underlying)
  return {
    chainId,
    executor: getAddress(trade.executor.address),
    portalDepositAdapter: executorAdapter(trade.executor, "portalDeposit"),
    base: { portal: getAddress(trade.base.portal), token: getAddress(trade.base.underlying) },
    held: { portal: getAddress(held.portal), token, asset: token },
  }
}

/**
 * Reads the chain and binds `holding`'s trade to its executor's adapters. Throws
 * `move.routeMismatch` when the trade's path does not fit the chain, and `move.routeUnread` when a
 * read fails.
 */
export async function readSpotRoute(
  client: Pick<PublicClient, "getChainId" | "readContract" | "getBlock" | "simulateBlocks">,
  holding: TradedSpotHolding,
): Promise<HoldingRoute> {
  try {
    const deployment = spotDeployment(holding, BigInt(await client.getChainId()))
    const { trade } = holding
    const conversion = await bindUniswapV3(client, deployment, trade.executor, trade)
    return { deployment, terms: NO_TERMS, conversion }
  } catch (error) {
    if (error instanceof WalletError) throw error
    throw new WalletError("move.routeUnread", `${holding.id}: ${String(error)}`, { cause: error })
  }
}

/** The bridge key of wrapped ether, the one asset a sale's tip is priced for. */
const WRAPPED_ETHER = "weth"

/**
 * What the relayer's tip of a trade is priced in: the base's token at par for a buy, and the asset
 * for a sale, where wrapped ether is worth ETH. Throws `holding.unsupported` for a sale of
 * another asset, which has no price here.
 */
export function spotTipToken(
  holding: TradedSpotHolding,
  direction: MoveDirection,
  eth: EthUsdSource,
): TipTokenPrice | undefined {
  if (direction === "in") return undefined
  if (holding.held.key !== WRAPPED_ETHER) {
    throw new WalletError("holding.unsupported", `${holding.id}: no tip price for its token`)
  }
  return { kind: "feed", feed: ethUsdFeedOf(eth), decimals: 18 }
}
