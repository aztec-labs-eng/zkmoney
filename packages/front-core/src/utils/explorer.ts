import { Network } from "@obsidion/core/constants"

/**
 * L2 (Aztec) explorer tx-effects base URL; sandbox routes at the given local node. The plain hosts
 * show the current Aztec major version. `retiredMajor` picks a retired one's explorer, which
 * aztecscan serves at `v<major>.`.
 */
export function l2ExplorerTxEffectsBase(
  network: Network | string,
  nodeUrl: string,
  retiredMajor?: string,
): string {
  const prefix = retiredMajor && /^\d+$/.test(retiredMajor) ? `v${retiredMajor}.` : ""
  switch (network) {
    case Network.MAINNET:
      return `https://${prefix}aztecscan.xyz/tx-effects/`
    case Network.SANDBOX:
      return `${nodeUrl}/tx-effects/`
    case Network.TESTNET:
    default:
      return `https://${prefix}testnet.aztecscan.xyz/tx-effects/`
  }
}

/** Public explorers: the L1s and the bridge's origin chains. Local anvil has none. */
const EXPLORERS: Record<number, string> = {
  1: "https://etherscan.io",
  11155111: "https://sepolia.etherscan.io",
  8453: "https://basescan.org",
  42161: "https://arbiscan.io",
  10: "https://optimistic.etherscan.io",
  137: "https://polygonscan.com",
  999: "https://hyperevmscan.io",
  59144: "https://lineascan.build",
  130: "https://uniscan.xyz",
  57073: "https://explorer.inkonchain.com",
  480: "https://worldchain-mainnet-explorer.alchemy.com",
  324: "https://explorer.zksync.io",
  43114: "https://snowscan.xyz",
  143: "https://monadvision.com",
  9745: "https://plasmascan.to",
  4326: "https://megaeth.blockscout.com",
  56: "https://bscscan.com",
  1868: "https://soneium.blockscout.com",
  4217: "https://explore.mainnet.tempo.xyz",
  4663: "https://robinhoodchain.blockscout.com",
  5042: "https://explorer.arc.io",
}

const explorerOrigin = (chainId: number): string | null => EXPLORERS[chainId] ?? null

/** A tx link, or null on chains with no public explorer (local anvil). */
export function l1TxUrl(chainId: number, txHash: string): string | null {
  const origin = explorerOrigin(chainId)
  return origin ? `${origin}/tx/${txHash}` : null
}

/** An address link, or null on chains with no public explorer. */
export function l1AddressUrl(chainId: number, address: string): string | null {
  const origin = explorerOrigin(chainId)
  return origin ? `${origin}/address/${address}` : null
}
