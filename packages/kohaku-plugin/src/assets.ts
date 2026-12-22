import type { AssetId } from "@kohaku-eth/plugins"
import { UnsupportedAssetError } from "@kohaku-eth/plugins"
import type { SipaRow } from "@obsidion/front-core/headless"
import { isAddressEqual, type Address } from "viem"

/** A token the pinned deployment takes: the row its deposits settle on, which also holds its balance. */
export interface ShieldRoute {
  row: SipaRow
  /** The ERC-20 the user sends: the row's own token, or one the SIPA swaps into it. */
  token: Address
}

/** The ERC-20 an asset names; native ETH and NFTs are not zk.money assets. */
function erc20Of(asset: AssetId): Address {
  if (asset.__type !== "erc20") throw new UnsupportedAssetError(asset)
  return asset.contract as Address
}

/** The row whose own token is `asset`: what `balance` and `prepareUnshield` take. */
export function rowOf(rows: readonly SipaRow[], asset: AssetId): SipaRow {
  const token = erc20Of(asset)
  const row = rows.find((r) => isAddressEqual(r.token.address, token))
  if (!row) throw new UnsupportedAssetError(asset)
  return row
}

/** Where a deposit of `asset` settles: its own row, or the row a SIPA swaps it into. */
export function shieldRouteOf(rows: readonly SipaRow[], asset: AssetId): ShieldRoute {
  const token = erc20Of(asset)
  const row =
    rows.find((r) => isAddressEqual(r.token.address, token)) ??
    rows.find((r) => r.swapped.some((s) => isAddressEqual(s.address, token)))
  if (!row || !row.intents.includes("deposit")) throw new UnsupportedAssetError(asset)
  return { row, token }
}

export const assetIdOf = (row: SipaRow): AssetId => ({
  __type: "erc20",
  contract: row.token.address,
})
