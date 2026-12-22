import type { SpotHolding } from "@obsidion/core/oxide"
import { displayTokenSymbol } from "@obsidion/core/constants"
import { isNativeEth, type ChatItem, type QueryState } from "@obsidion/front-core/headless"
import { countsInOwnUnits } from "../../format"

export type AssetWords = Readonly<Record<string, { symbol: string } | undefined>>

export const assetSymbol = (words: AssetWords, id: string): string =>
  words[id]?.symbol ?? id.toUpperCase()

export type AssetUnits = ReadonlyMap<string, string>

export function selectAssetUnits(
  assets: QueryState<readonly Pick<SpotHolding, "id" | "held">[]>,
  words: AssetWords,
): AssetUnits | undefined {
  if (assets.status !== "ready") return undefined
  return new Map(
    assets.value.flatMap(({ id, held }) => {
      const symbol = assetSymbol(words, id)
      return [
        [held.underlying.toLowerCase(), symbol],
        [held.l2Token.toLowerCase(), symbol],
      ]
    }),
  )
}

const UNWRAPPED = "ETH"

export const depositUnit = (
  units: AssetUnits | undefined,
  record: { rowToken?: string; tokenAddress?: string; tokenSymbol?: string },
): string | undefined => {
  const token = record.rowToken ?? record.tokenAddress
  if (!token || isNativeEth(token)) return undefined
  const named = units?.get(token.toLowerCase())
  if (named) return named
  const symbol = record.tokenSymbol && displayTokenSymbol(record.tokenSymbol)
  if (symbol === "WETH") return UNWRAPPED
  return symbol && countsInOwnUnits(symbol) ? symbol : undefined
}

export const withdrawalUnit = (
  units: AssetUnits | undefined,
  record: { deployment?: { l2Token: string }; executorUnwrap?: object },
): string | undefined =>
  (record.deployment && units?.get(record.deployment.l2Token.toLowerCase())) ??
  (record.executorUnwrap ? UNWRAPPED : undefined)

export const chatUnit = (
  units: AssetUnits | undefined,
  { source }: Pick<ChatItem, "source">,
): string | undefined => {
  if (source.kind === "deposit") return depositUnit(units, source.record)
  if (source.kind === "withdrawal") return withdrawalUnit(units, source.record)
  return undefined
}
