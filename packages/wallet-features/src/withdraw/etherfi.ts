import type { Address } from "viem"
import type { EtherfiAddressVerdict, Lookup } from "@obsidion/front-core/headless"
import type { BridgeOutChain } from "../flows/withdraw/bridgeOutQuote"
import type { WithdrawalReceiveAsset } from "./withdrawAssets"

/** Where ether.fi Cash shows the user the address its balance is funded at. */
export const ETHERFI_SHARE_ADDRESS_URL = "https://www.ether.fi/app/cash/add/crypto/share-address"

/** What ether.fi Cash credits: USDC and USDT. DAI and ETH sent there are not credited. */
export const ETHERFI_RECEIVE_ASSETS: readonly WithdrawalReceiveAsset[] = ["USDC", "USDT"]

/**
 * The chains where a Cash account's own address takes USDC and USDT, by id: OP Mainnet, where the
 * account lives, and the top-up chains Ethereum, Arbitrum, Base and HyperEVM, which bridge to it.
 * ether.fi's other networks deposit through a provider address of their own, never this one.
 */
export const ETHERFI_TOP_UP_CHAINS: ReadonlySet<number> = new Set([1, 10, 42161, 8453, 999])

/** The bridge-out routes an ether.fi Cash address can take: those on its top-up chains. */
export const etherfiRoutes = (routes: readonly BridgeOutChain[]): BridgeOutChain[] =>
  routes.filter((route) => ETHERFI_TOP_UP_CHAINS.has(route.chain.chainId))

/**
 * The verdict for the address in the field: `idle` while there is none, `checking` until the
 * lookup answers for the address still there, and `unknown` once a read runs late.
 */
export function selectEtherfiAddressVerdict(
  address: Address | null,
  lookup: Lookup<EtherfiAddressVerdict>,
): EtherfiAddressVerdict {
  if (!address) return { kind: "idle" }
  if (lookup.status === "answered") return lookup.value
  return lookup.status === "waiting" && lookup.late ? { kind: "unknown" } : { kind: "checking" }
}
