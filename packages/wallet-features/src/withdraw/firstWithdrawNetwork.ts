/**
 * Where the bridge entry's withdraw flow opens: the network last picked to withdraw to while the
 * routes still offer it, else Ethereum.
 */
export const firstWithdrawNetwork = ({
  networks,
  l1ChainId,
  lastNetwork,
}: {
  /** Ethereum first, then the bridge chains in profile order. */
  networks: readonly { chainId: number }[]
  l1ChainId: number
  lastNetwork?: number
}): number => networks.find((network) => network.chainId === lastNetwork)?.chainId ?? l1ChainId
