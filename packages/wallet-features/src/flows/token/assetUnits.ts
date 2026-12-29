import type { SpotHolding } from "@obsidion/core/oxide"
import { displayTokenSymbol } from "@obsidion/core/constants"
import { isNativeEth, type ChatItem, type QueryState } from "@obsidion/front-core/headless"
import { countsInOwnUnits } from "../../format"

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

/** What an unwrap pays, and what wrapped ether reads as, whatever the profile calls the asset. */
const UNWRAPPED = "ETH"

/**
 * The symbol a deposit counts in when it settles in an investing asset's token: it reads in the
 * asset's units, never in dollars. Funds the deposit address wraps settle in the record's row token.
 * A token `units` does not name counts in its own symbol when that is no dollar coin's, so an
 * unread or failed assets read never shows ether as dollars, and wrapped ether reads as ETH.
 */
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

/**
 * The symbol a withdrawal counts in when it burns an investing asset's token: it reads in the
 * asset's units, never in dollars. An unwrap `units` does not name counts in the ether it pays.
 */
export const withdrawalUnit = (
  units: AssetUnits | undefined,
  record: { deployment?: { l2Token: string }; executorUnwrap?: object },
): string | undefined =>
  (record.deployment && units?.get(record.deployment.l2Token.toLowerCase())) ??
  (record.executorUnwrap ? UNWRAPPED : undefined)

/** The symbol a contact's bubble counts in, when its deposit or withdrawal moves an investing asset. */
export const chatUnit = (
  units: AssetUnits | undefined,
  { source }: Pick<ChatItem, "source">,
): string | undefined => {
  if (source.kind === "deposit") return depositUnit(units, source.record)
  if (source.kind === "withdrawal") return withdrawalUnit(units, source.record)
  return undefined
}
