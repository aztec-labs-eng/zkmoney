import type { Address } from "viem"

/**
 * Amount-less EIP-681 ERC-20 transfer URI — the sender enters the amount in
 * their own wallet (plan R6, no `uint256`).
 *
 * Format: `ethereum:<tokenContract>@<chainId>/transfer?address=<to>`
 *
 * Duplicated from `packages/mobile/wallet-mobile/src/wallet/eip681.ts`; this is
 * a standalone, zero-`@obsidion`-dep package, so the ~one-liner is copied rather
 * than imported. Spec: https://eips.ethereum.org/EIPS/eip-681
 */
export function buildErc20TransferUriWithoutAmount(opts: {
  token: Address
  chainId: number
  to: Address
}): string {
  return `ethereum:${opts.token}@${opts.chainId}/transfer?address=${opts.to}`
}
