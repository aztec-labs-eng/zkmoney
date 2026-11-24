import type { BridgeOutChain } from "@obsidion/wallet-features/engine/withdraw/bridgeOutQuote"
import type { WithdrawalReceiveAsset } from "@obsidion/wallet-features/withdraw/withdrawAssets"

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
