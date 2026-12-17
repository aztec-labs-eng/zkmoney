import { UNREAD, type Session } from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"
import { selectAssetUnits, type AssetUnits, type AssetWords } from "./assetUnits"

/** The symbol each investing asset's L1 token counts in; undefined for a visitor and until read. */
export function useAssetUnits({
  moveCommands,
  page,
}: Pick<Session, "moveCommands"> & {
  page: {
    chain: Pick<Session["page"]["chain"], "spotHoldings">
    config: { investCopy: AssetWords }
  }
}): AssetUnits | undefined {
  const { investCopy } = page.config
  return useStore(moveCommands ? page.chain.spotHoldings : UNREAD, (assets) =>
    selectAssetUnits(assets, investCopy),
  )
}
