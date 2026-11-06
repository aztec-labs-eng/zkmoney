// What retired versions hold for the account, valued where an upgrade lands it: Main, a yield
// holding (Savings) or a spot holding (Invest).
import { readTokenPrice } from "@obsidion/sdk"
import { erc20Abi, erc4626Abi } from "viem"
import type { Address, Hex } from "viem"
import type { PriceSource } from "../../engine/holdings"
import { toUsd, USD_DECIMALS } from "../services/holdings/holdingFigures"
import { readSavingsVault } from "../services/savings/savingsRate"
import { SHARE, savingsValue } from "../services/savings/savingsMath"

/** Where an upgrade lands a retired version's token. */
export type OldVersionDestination =
  | { kind: "main" }
  /** `portal` is the holding bridge's, whose underlying is the vault. */
  | { kind: "yield"; portal: Address }
  /** `token` is the asset; without `price` it counts as one USD. */
  | { kind: "spot"; token: Address; price?: PriceSource }

export type OldVersionKind = OldVersionDestination["kind"]

/** `amount` of the retired token at its destination's price, in USD base units. */
export async function oldVersionValue(
  client: Parameters<typeof readTokenPrice>[0],
  destination: OldVersionDestination,
  amount: bigint,
): Promise<bigint> {
  switch (destination.kind) {
    case "main":
      return amount
    case "yield": {
      const vault = await readSavingsVault(client, destination.portal)
      const sharePrice = await client.readContract({
        address: vault,
        abi: erc4626Abi,
        functionName: "convertToAssets",
        args: [SHARE],
      })
      return savingsValue(amount, sharePrice)
    }
    case "spot": {
      const decimals = await client.readContract({
        address: destination.token,
        abi: erc20Abi,
        functionName: "decimals",
      })
      const usdPerToken = destination.price
        ? (
            await readTokenPrice(client, {
              kind: "feed",
              feed: destination.price.feed as Hex,
              decimals: USD_DECIMALS,
            })
          ).usdPerToken
        : 10n ** BigInt(USD_DECIMALS)
      return (toUsd(amount, decimals) * usdPerToken) / 10n ** BigInt(USD_DECIMALS)
    }
  }
}

/** What retired versions hold, by where an upgrade lands it, in USD base units. */
export interface OldVersionTotals {
  main: bigint
  savings: bigint
  invest: bigint
}

/** `held` summed by its source's destination; a source no scan placed counts as Main's. */
export function selectOldVersionTotals(
  held: readonly { source: string; value: bigint }[],
  kinds: ReadonlyMap<string, OldVersionKind>,
): OldVersionTotals {
  const totals: OldVersionTotals = { main: 0n, savings: 0n, invest: 0n }
  for (const { source, value } of held) {
    const kind = kinds.get(source.toLowerCase()) ?? "main"
    if (kind === "yield") totals.savings += value
    else if (kind === "spot") totals.invest += value
    else totals.main += value
  }
  return totals
}
