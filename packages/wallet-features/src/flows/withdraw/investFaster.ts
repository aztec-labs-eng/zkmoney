import {
  WalletError,
  type ChainReads,
  type FasterBridge,
  type FasterOffer,
} from "@obsidion/front-core/headless"
import { investExit } from "./withdrawSource"

/**
 * The bridge a tipped burn of the investing asset `assetId` leaves through: the prover subsidy its
 * own tuple names, and its tip valued by its exit's feed, in the asset's own units.
 */
export function investFasterBridge(
  chain: Pick<ChainReads, "spotAssets">,
  assetId: string,
): FasterBridge {
  return {
    read: async (signal, chainId) => {
      const asset = (await chain.spotAssets.read(signal)).find((held) => held.id === assetId)
      const exit = asset && investExit(asset)
      if (!asset || !exit) throw new WalletError("config.invalid", `${assetId} has no exit`)
      return {
        proverSubsidy: asset.held.tuple.proverSubsidy,
        tipToken: { kind: "feed", feed: exit.tipFeed(chainId), decimals: asset.decimals },
      }
    },
  }
}

declare module "@obsidion/front-core/headless" {
  interface SessionParts {
    /** The Faster tip of a withdrawal of an investing asset, by its id, on the asset's bridge. */
    investFasterOffer: (assetId: string) => FasterOffer
  }
}
