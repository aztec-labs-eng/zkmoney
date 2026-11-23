import type { TokenInTxService } from "@obsidion/front-core"
import { resolveAssetConstants } from "@obsidion/front-core/assets"
import type { Network, Token } from "@obsidion/sdk"
import { formatUnits } from "viem"

/** The wallet token as a transfer's row shows it, carrying `atomic` base units. */
export function rowToken(
  network: Network,
  token: Pick<Token, "address" | "name" | "symbol" | "decimals">,
  atomic: bigint,
): TokenInTxService {
  const asset = resolveAssetConstants(network).DAI
  return {
    address: token.address,
    name: token.name,
    symbol: token.symbol,
    decimals: token.decimals,
    logo: asset.logo,
    price: asset.price,
    amount: Number(formatUnits(atomic, token.decimals)),
  }
}
