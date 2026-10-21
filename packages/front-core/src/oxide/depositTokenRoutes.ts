import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { depositPayoutTokenFor, depositTokensFor } from "@oxide/l1-contracts"
import {
  sipaIntentRow,
  type OxideDeploymentTable,
  type OxideTableRow,
  type SipaIntentName,
} from "@obsidion/core/oxide"
import type { Address } from "viem"

/** A token a SIPA of the pinned table accepts, and the row its sweep settles on. */
export interface DepositTokenRoute {
  /** The token the sender sends. */
  token: Address
  row: OxideTableRow
  /** The SIPA swaps `token` into the row's token before it deposits. */
  swapped: boolean
}

/**
 * Every token a SIPA of the table accepts for `intent`, each with the row its sweep reads: each row's own token, and
 * each token Oxide's SIPA swaps into a row's token on this chain (the mainnet USDC and USDT, into DAI). A row's swap
 * inputs follow it. A row is left out when `intent` does not settle on it, so a registration lists only the fee
 * token's row, and a token the SIPA swaps away settles on the row it swaps into.
 */
export function depositTokenRoutes(
  table: OxideDeploymentTable,
  chainId: number | bigint,
  intent: SipaIntentName = "deposit",
): DepositTokenRoute[] {
  const chain = BigInt(chainId)
  const routes: DepositTokenRoute[] = []
  const seen = new Set<string>()
  const add = (token: EthAddress, row: OxideTableRow, swapped: boolean) => {
    const key = token.toString().toLowerCase()
    if (seen.has(key)) return
    seen.add(key)
    routes.push({ token: token.toString() as Address, row, swapped })
  }
  for (const row of table.rows) {
    if (sipaIntentRow(table, intent, row.bridge.underlying)?.bridge !== row.bridge) continue
    const own = EthAddress.fromString(row.bridge.underlying)
    if (depositPayoutTokenFor(chain, own).equals(own)) add(own, row, false)
    for (const token of depositTokensFor(chain, own)) {
      if (!token.equals(own) && depositPayoutTokenFor(chain, token).equals(own))
        add(token, row, true)
    }
  }
  return routes
}

/** Whether a SIPA sweep of `sent` settles on the row of `rowToken` on this chain: `sent` is it, or swaps into it. */
export function sweepsInto(chainId: number | bigint, sent: string, rowToken: string): boolean {
  try {
    return depositPayoutTokenFor(BigInt(chainId), EthAddress.fromString(sent)).equals(
      EthAddress.fromString(rowToken),
    )
  } catch {
    return false
  }
}
