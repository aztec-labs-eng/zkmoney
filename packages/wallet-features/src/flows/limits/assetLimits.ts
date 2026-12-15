import type { QueryState, SpotAsset } from "@obsidion/front-core/headless"
import { assetFigure } from "../../format"
import type { AssetLimitFact } from "../../limits/aboutLimitsView"
import { assetSymbol, type AssetWords } from "../token/assetUnits"

/**
 * The maximum per deposit of each investing asset `listed` names, as About limits states it. None
 * until the assets are read.
 */
export function selectAssetLimits(
  assets: QueryState<readonly Pick<SpotAsset, "id" | "decimals" | "txAmountCap">[]>,
  listed: readonly string[] | undefined,
  words: AssetWords,
): AssetLimitFact[] {
  if (assets.status !== "ready") return []
  return (listed ?? []).flatMap((id) => {
    const asset = assets.value.find((a) => a.id === id)
    if (!asset) return []
    const symbol = assetSymbol(words, id)
    return [{ symbol, deposit: assetFigure(asset.txAmountCap, asset.decimals, symbol) }]
  })
}
