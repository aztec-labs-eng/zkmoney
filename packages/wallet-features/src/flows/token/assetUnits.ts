import type { SpotHolding } from "@obsidion/core/oxide"
import type { QueryState } from "@obsidion/front-core/headless"

/** The words the profile gives its investing assets, by asset id. */
export type AssetWords = Readonly<Record<string, { symbol: string } | undefined>>

/** The symbol an investing asset counts in: the profile's, else its id in upper case. */
export const assetSymbol = (words: AssetWords, id: string): string =>
  words[id]?.symbol ?? id.toUpperCase()

/** The symbol each investing asset's L1 token counts in, by that token in lowercase. */
export type AssetUnits = ReadonlyMap<string, string>

/** `AssetUnits` of the deployment's investing assets; undefined until they are read. */
export function selectAssetUnits(
  assets: QueryState<readonly Pick<SpotHolding, "id" | "held">[]>,
  words: AssetWords,
): AssetUnits | undefined {
  if (assets.status !== "ready") return undefined
  return new Map(
    assets.value.map(({ id, held }) => [held.underlying.toLowerCase(), assetSymbol(words, id)]),
  )
}

/**
 * The symbol a deposit counts in when it settles in an investing asset's token: it reads in the
 * asset's units, never in dollars. Funds the deposit address wraps settle in the record's row token.
 */
export const depositUnit = (
  units: AssetUnits | undefined,
  record: { rowToken?: string; tokenAddress?: string },
): string | undefined => {
  const token = record.rowToken ?? record.tokenAddress
  return token ? units?.get(token.toLowerCase()) : undefined
}
