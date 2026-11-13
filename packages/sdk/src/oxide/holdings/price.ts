// A spot holding's dollar price, read through the tip seam's feed reader.
import { WalletError } from "@obsidion/core/errors"
import type { PriceSource } from "@obsidion/core/oxide"
import { AGGREGATOR_V3_READ_ABI } from "@oxide/oxide-client/eth_usd_price_feed.js"
import type { PortalTokenPrice } from "@oxide/oxide-client/partial_epoch_proof_profit.js"
import { getAddress, parseAbi } from "viem"
import type { Address, PublicClient } from "viem"
import { ETH_USD_FEED_DECIMALS, readTokenPrice } from "../tip/tipQuote.js"
import type { TipTokenPrice } from "../tip/tipQuote.js"

export type PriceClient = Pick<PublicClient, "readContract" | "getBlock">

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

/**
 * USD per whole asset, 18 decimals. Throws `move.priceUnread` on a stale, non-positive or
 * unreadable answer.
 */
export async function readAssetUsd(
  client: PriceClient,
  source: PriceSource,
  decimals: number,
): Promise<PortalTokenPrice> {
  try {
    return await readTokenPrice(client, priceTipToken(source, decimals))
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
    const address = feedOf(source)
    const [feedDecimals, [, answer]] = await Promise.all([
      client.readContract({
        address,
        abi: FEED_DECIMALS_ABI,
        functionName: "decimals",
        blockNumber,
      }),
      client.readContract({
        address,
        abi: AGGREGATOR_V3_READ_ABI,
        functionName: "latestRoundData",
        blockNumber,
      }),
    ])
    if (BigInt(feedDecimals) !== ETH_USD_FEED_DECIMALS) {
      throw new Error(`the feed answers with ${feedDecimals} decimals`)
    }
    if (answer <= 0n) throw new Error(`the feed answered ${answer}`)
    return { usdPerToken: answer * 10n ** (18n - ETH_USD_FEED_DECIMALS), decimals }
  } catch (error) {
    throw priceUnread(source, error)
  }
}
