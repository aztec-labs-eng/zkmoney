import type { SpotHolding } from "@obsidion/core/oxide"
import type { ChatItem, QueryState } from "@obsidion/front-core/headless"

/** The words the profile gives its investing assets, by asset id. */
export type AssetWords = Readonly<Record<string, { symbol: string } | undefined>>

/** The symbol an investing asset counts in: the profile's, else its id in upper case. */
export const assetSymbol = (words: AssetWords, id: string): string =>
  words[id]?.symbol ?? id.toUpperCase()

/**
 * The symbol each investing asset counts in, by its L1 token and by its L2 token, each in
 * lowercase: a deposit names the first, a withdrawal the second.
 */
export type AssetUnits = ReadonlyMap<string, string>

/** `AssetUnits` of the deployment's investing assets; undefined until they are read. */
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

/**
 * The symbol a withdrawal counts in when it burns an investing asset's token: it reads in the
 * asset's units, never in dollars.
 */
export const withdrawalUnit = (
  units: AssetUnits | undefined,
  record: { deployment?: { l2Token: string } },
): string | undefined =>
  record.deployment ? units?.get(record.deployment.l2Token.toLowerCase()) : undefined

/** The symbol a contact's bubble counts in, when its deposit or withdrawal moves an investing asset. */
export const chatUnit = (
  units: AssetUnits | undefined,
  { source }: Pick<ChatItem, "source">,
): string | undefined => {
  if (source.kind === "deposit") return depositUnit(units, source.record)
  if (source.kind === "withdrawal") return withdrawalUnit(units, source.record)
  return undefined
}
