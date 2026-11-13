// A spot holding's dollar price, from its price source's feed.
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { WalletError } from "@obsidion/core/errors"
import type { PriceSource } from "@obsidion/core/oxide"
import { AGGREGATOR_V3_READ_ABI, readUsdPerEth } from "@oxide/oxide-client/eth_usd_price_feed.js"
import type { EthUsdPriceFeedClient } from "@oxide/oxide-client/eth_usd_price_feed.js"
import type { PortalTokenPrice } from "@oxide/oxide-client/partial_epoch_proof_profit.js"
import { erc20Abi, getAddress, parseAbi } from "viem"
import type { Address, PublicClient } from "viem"
import { ETH_USD_FEED_DECIMALS } from "../tip/tipQuote.js"
import type { TipTokenPrice } from "../tip/tipQuote.js"
import type { HoldingDeployment } from "./holdingDeployment.js"

export type PriceClient = Pick<PublicClient, "readContract" | "getBlock">

/** The L1 head a price is aged against. */
export interface PriceHead {
  timestamp: bigint
}

const FEED_DECIMALS_ABI = parseAbi(["function decimals() view returns (uint8)"])

function feedOf(source: PriceSource): Address {
  switch (source.kind) {
    case "chainlink":
      return getAddress(source.feed)
  }
}

/** The tip seam's view of a spot price, for a token of `decimals`. */
export function priceTipToken(source: PriceSource, decimals: number): TipTokenPrice {
  return { kind: "feed", feed: feedOf(source), decimals }
}

/** `move.priceUnread`, for `source` failing with `error`. */
const priceUnread = (source: PriceSource, error: unknown) =>
  new WalletError(
    "move.priceUnread",
    `${source.kind} ${source.feed}: ${error instanceof Error ? error.message : String(error)}`,
    { cause: error },
  )

// A feed's decimals never change, so each client reads them once per feed.
const feedDecimals = new WeakMap<object, Map<Address, Promise<number>>>()

function readFeedDecimals(client: Pick<PublicClient, "readContract">, feed: Address) {
  const feeds = feedDecimals.get(client) ?? new Map<Address, Promise<number>>()
  feedDecimals.set(client, feeds)
  const known = feeds.get(feed)
  if (known) return known
  const read = client.readContract({
    address: feed,
    abi: FEED_DECIMALS_ABI,
    functionName: "decimals",
  })
  feeds.set(feed, read)
  read.catch(() => feeds.delete(feed))
  return read
}

/** A whole asset's price at a feed `answer`, once the feed is known to answer in 8 decimals. */
async function usdPerAsset(
  client: Pick<PublicClient, "readContract">,
  feed: Address,
  answer: Promise<bigint>,
  decimals: number,
): Promise<PortalTokenPrice> {
  const [scale, usd] = await Promise.all([readFeedDecimals(client, feed), answer])
  if (BigInt(scale) !== ETH_USD_FEED_DECIMALS) {
    throw new Error(`the feed answers with ${scale} decimals`)
  }
  return { usdPerToken: usd * 10n ** (18n - ETH_USD_FEED_DECIMALS), decimals }
}

/**
 * USD per whole asset, 18 decimals, aged against `head` when given, else the latest block. Throws
 * `move.priceUnread` on a stale, non-positive or unreadable answer.
 */
export async function readAssetUsd(
  client: PriceClient,
  source: PriceSource,
  decimals: number,
  head?: PriceHead,
): Promise<PortalTokenPrice> {
  try {
    const feed = feedOf(source)
    const aged: EthUsdPriceFeedClient = head
      ? { readContract: (read) => client.readContract(read), getBlock: async () => head }
      : client
    return await usdPerAsset(
      client,
      feed,
      readUsdPerEth(aged, EthAddress.fromString(feed)),
      decimals,
    )
  } catch (error) {
    throw priceUnread(source, error)
  }
}

/**
 * USD per whole asset at `blockNumber`, 18 decimals: a record of what something was worth then, so
 * the answer's age is not checked. Throws `move.priceUnread` on a non-positive or unreadable answer.
 */
export async function readAssetUsdAt(
  client: Pick<PublicClient, "readContract">,
  source: PriceSource,
  decimals: number,
  blockNumber: bigint,
): Promise<PortalTokenPrice> {
  try {
    const feed = feedOf(source)
    const answer = client
      .readContract({
        address: feed,
        abi: AGGREGATOR_V3_READ_ABI,
        functionName: "latestRoundData",
        blockNumber,
      })
      .then(([, answer]) => {
        if (answer <= 0n) throw new Error(`the feed answered ${answer}`)
        return answer
      })
    return await usdPerAsset(client, feed, answer, decimals)
  } catch (error) {
    throw priceUnread(source, error)
  }
}

/**
 * USD per whole held asset of `deployment` at `blockNumber`, as `readAssetUsdAt` reads it, with the
 * asset's decimals. Undefined for a holding with no price.
 */
export async function readHeldUsdAt(
  client: Pick<PublicClient, "readContract">,
  deployment: Pick<HoldingDeployment, "held" | "spot">,
  blockNumber: bigint,
): Promise<PortalTokenPrice | undefined> {
  if (!deployment.spot) return undefined
  const { held, spot } = deployment
  const decimals = await client
    .readContract({ address: held.asset, abi: erc20Abi, functionName: "decimals" })
    .catch((error: unknown) => {
      throw priceUnread(spot.price, error)
    })
  return readAssetUsdAt(client, spot.price, decimals, blockNumber)
}
