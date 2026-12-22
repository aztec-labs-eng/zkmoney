import type { QueryState, SpotAsset } from "@obsidion/front-core/headless"
import { assetFigure } from "../../format"
import type { AssetLimitFact } from "../../limits/aboutLimitsView"
import { assetSymbol, type AssetWords } from "../token/assetUnits"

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
    const maximum = assetFigure(asset.txAmountCap, asset.decimals, symbol)
    return [{ symbol, deposit: maximum, withdrawal: maximum }]
  })
}
