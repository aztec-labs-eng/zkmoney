import { UNREAD, type Session } from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"
import type { AssetLimitFact } from "../../limits/aboutLimitsView"
import type { AssetWords } from "../token/assetUnits"
import { selectAssetLimits } from "./assetLimits"

/** Each listed investing asset's maximum per deposit; none for a visitor and until read. */
export function useAssetLimits({
  moveCommands,
  page,
}: Pick<Session, "moveCommands"> & {
  page: {
    chain: Pick<Session["page"]["chain"], "spotAssets">
    config: { invest: readonly string[] | undefined; investCopy: AssetWords }
  }
}): AssetLimitFact[] {
  const { invest, investCopy } = page.config
  return useStore(moveCommands ? page.chain.spotAssets : UNREAD, (assets) =>
    selectAssetLimits(assets, invest, investCopy),
  )
}
