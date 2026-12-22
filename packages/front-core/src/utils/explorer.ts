import { Network } from "@obsidion/core/constants"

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
