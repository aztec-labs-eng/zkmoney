import {
  WalletError,
  type ChainReads,
  type FasterBridge,
  type FasterOffer,
} from "@obsidion/front-core/headless"
import { ethUsdFeedOf } from "@obsidion/sdk"
import { leavesAsEth } from "../withdraw/withdrawSource"

/**
 * Wrapped ether's bridge for a tipped burn: the prover subsidy its own tuple names, and its tip
 * valued at ETH's price, so the tip is in wei.
 */
export function wethFasterBridge(
  chain: Pick<ChainReads, "spotAssets">,
  l1ChainId: number,
): FasterBridge {
  return {
    tuple: async (signal) => {
      const asset = (await chain.spotAssets.read(signal)).find(leavesAsEth)
      if (!asset) throw new WalletError("config.invalid", "no investing asset leaves as ETH")
      return asset.held.tuple
    },
    token: { kind: "feed", feed: ethUsdFeedOf({ chainId: BigInt(l1ChainId) }), decimals: 18 },
  }
}

declare module "@obsidion/front-core/headless" {
  interface SessionParts {
    /** The Faster tip of a withdrawal as ETH, on wrapped ether's bridge. */
    investFasterOffer: FasterOffer
  }
}
