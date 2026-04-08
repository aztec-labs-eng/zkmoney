import { parseUnits, type Address } from "viem"

/**
 * Build an EIP-681 ERC-20 transfer URI.
 *
 * Format: ethereum:<tokenContract>@<chainId>/transfer?address=<to>&uint256=<rawAmount>
 *
 * Spec: https://eips.ethereum.org/EIPS/eip-681
 *
 * iOS routes `ethereum:` URLs to whichever wallet has registered as a handler
 * (Coinbase Wallet, MetaMask, Rainbow, Trust, etc.). The wallet opens
 * pre-filled with the transfer; the user signs; the wallet broadcasts via its
 * own RPC. There is NO callback to the originating dapp — the dapp learns
 * about the transfer by watching the destination address on-chain.
 */
export function buildErc20TransferUri(opts: {
  token: Address
  chainId: number
  to: Address
  amount: string // human-readable, e.g. "1.5"
  decimals: number
}): string {
  const rawAmount = parseUnits(opts.amount, opts.decimals).toString()
  return `ethereum:${opts.token}@${opts.chainId}/transfer?address=${opts.to}&uint256=${rawAmount}`
}

/** ERC-20 transfer URI without `uint256` (amount entered in the sending wallet). */
export function buildErc20TransferUriWithoutAmount(opts: {
  token: Address
  chainId: number
  to: Address
}): string {
  return `ethereum:${opts.token}@${opts.chainId}/transfer?address=${opts.to}`
}
