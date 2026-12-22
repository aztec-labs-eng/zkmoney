import type { Address } from "viem"
import type { EtherfiAddressVerdict, Lookup } from "@obsidion/front-core/headless"
import type { BridgeOutChain } from "../flows/withdraw/bridgeOutQuote"
import type { WithdrawalReceiveAsset } from "./withdrawAssets"

export const ETHERFI_SHARE_ADDRESS_URL = "https://www.ether.fi/app/cash/add/crypto/share-address"

export const ETHERFI_RECEIVE_ASSETS: readonly WithdrawalReceiveAsset[] = ["USDC", "USDT"]

export const ETHERFI_TOP_UP_CHAINS: ReadonlySet<number> = new Set([1, 10, 42161, 8453, 999])

export const etherfiRoutes = (routes: readonly BridgeOutChain[]): BridgeOutChain[] =>
  routes.filter((route) => ETHERFI_TOP_UP_CHAINS.has(route.chain.chainId))

export function selectEtherfiAddressVerdict(
  address: Address | null,
  lookup: Lookup<EtherfiAddressVerdict>,
): EtherfiAddressVerdict {
  if (!address) return { kind: "idle" }
  if (lookup.status === "answered") return lookup.value
  return lookup.status === "waiting" && lookup.late ? { kind: "unknown" } : { kind: "checking" }
}
