import {
  ETH_USD_FEED_DECIMALS,
  priceFeedForChainId,
  readUsdPerEth,
  weiToUSD,
} from "@obsidion/app-client/eth_usd_price_feed.js"
import {
  WEI_PER_ETH,
  gasCostAtQuotePrice,
  type L1OperationQuoteBlock,
} from "@obsidion/app-client/l1_operation_quote.js"
import {
  PAR_TOKEN_PRICE,
  type PortalTokenPrice,
} from "@obsidion/app-client/partial_epoch_proof_profit.js"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import type { Address, FeeValuesEIP1559, PublicClient } from "viem"
import { L1_OPERATION_TIP_MARGIN_BPS } from "@obsidion/core/constants"

export type TipTokenPrice =
  | { kind: "fixed"; price: PortalTokenPrice }
  | { kind: "feed"; feed: Address; decimals: number }

export const PAR_TIP_TOKEN: TipTokenPrice = { kind: "fixed", price: PAR_TOKEN_PRICE }

export type EthUsdSource = { chainId: bigint } | { feed: Address }

type FeedReader = Parameters<typeof readUsdPerEth>[0]
type TipPriceReader = FeedReader & Pick<PublicClient, "readContract">

export function readEthUsd(client: FeedReader, chainId: bigint): Promise<bigint> {
  return readUsdPerEth(client, EthAddress.fromString(ethUsdFeedOf({ chainId })))
}

export { ETH_USD_FEED_DECIMALS }

export function ethUsdFeedOf(source: EthUsdSource): Address {
  return "feed" in source
    ? source.feed
    : (priceFeedForChainId(source.chainId).toString() as Address)
}

const FEED_DECIMALS_ABI = [
  {
    type: "function",
    name: "decimals",
    stateMutability: "view",
    inputs: [],
    outputs: [{ type: "uint8" }],
  },
] as const

const FEED_TO_USD = 10n ** (18n - ETH_USD_FEED_DECIMALS)

async function readTokenPrice(
  client: TipPriceReader,
  token: TipTokenPrice,
): Promise<PortalTokenPrice> {
  switch (token.kind) {
    case "fixed":
      return token.price
    case "feed": {
      const [feedDecimals, answer] = await Promise.all([
        client.readContract({
          address: token.feed,
          abi: FEED_DECIMALS_ABI,
          functionName: "decimals",
        }),
        readUsdPerEth(client, EthAddress.fromString(token.feed)),
      ])
      if (BigInt(feedDecimals) !== ETH_USD_FEED_DECIMALS)
        throw new Error(
          `price feed ${token.feed} answers with ${feedDecimals} decimals, not ${ETH_USD_FEED_DECIMALS}`,
        )
      return { usdPerToken: answer * FEED_TO_USD, decimals: token.decimals }
    }
  }
}

export interface TipPrices {
  usdPerEth: bigint
  token: PortalTokenPrice
}

export async function readTipPrices(
  client: TipPriceReader,
  args: { eth: EthUsdSource; token?: TipTokenPrice },
): Promise<TipPrices> {
  const [usdPerEth, token] = await Promise.all([
    readUsdPerEth(client, EthAddress.fromString(ethUsdFeedOf(args.eth))),
    readTokenPrice(client, args.token ?? PAR_TIP_TOKEN),
  ])
  return { usdPerEth, token }
}

function usdToToken(usd: bigint, price: PortalTokenPrice): bigint {
  return (usd * 10n ** BigInt(price.decimals) + price.usdPerToken - 1n) / price.usdPerToken
}

export function tokenWeiPerEth(prices: TipPrices): bigint {
  return usdToToken(weiToUSD(WEI_PER_ETH, prices.usdPerEth), prices.token)
}

export function tipQuote(
  prices: TipPrices,
  gas: { gasToCover: bigint; block: L1OperationQuoteBlock; feeValues: FeeValuesEIP1559 },
): bigint {
  return gasCostAtQuotePrice(gas.gasToCover, gas.block, gas.feeValues, tokenWeiPerEth(prices))
}

export function withTipMargin(minPayout: bigint): bigint {
  return (minPayout * L1_OPERATION_TIP_MARGIN_BPS + 9_999n) / 10_000n
}
