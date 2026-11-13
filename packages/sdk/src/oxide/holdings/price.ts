// A spot holding's dollar price, read through the tip seam's feed reader.
import { WalletError } from "@obsidion/core/errors"
import type { PriceSource } from "@obsidion/core/oxide"
import type { PortalTokenPrice } from "@oxide/oxide-client/partial_epoch_proof_profit.js"
import { getAddress } from "viem"
import type { PublicClient } from "viem"
import { readTokenPrice } from "../tip/tipQuote.js"
import type { TipTokenPrice } from "../tip/tipQuote.js"

export type PriceClient = Pick<PublicClient, "readContract" | "getBlock">

/** The tip seam's view of a spot price, for a token of `decimals`. */
export function priceTipToken(source: PriceSource, decimals: number): TipTokenPrice {
  switch (source.kind) {
    case "chainlink":
      return { kind: "feed", feed: getAddress(source.feed), decimals }
  }
}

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
    const reason = error instanceof Error ? error.message : String(error)
    throw new WalletError("move.priceUnread", `${source.kind} ${source.feed}: ${reason}`, {
      cause: error,
    })
  }
}
