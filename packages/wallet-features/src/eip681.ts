import type { Address } from "viem"

export function buildErc20TransferUri(opts: {
  token: Address
  chainId: number
  to: Address
  rawAmount: bigint
}): string {
  return `ethereum:${opts.token}@${opts.chainId}/transfer?address=${opts.to}&uint256=${opts.rawAmount}`
}

export function buildErc20TransferUriWithoutAmount(opts: {
  token: Address
  chainId: number
  to: Address
}): string {
  return `ethereum:${opts.token}@${opts.chainId}/transfer?address=${opts.to}`
}

export function buildEthTransferUriWithoutAmount(opts: { chainId: number; to: Address }): string {
  return `ethereum:${opts.to}@${opts.chainId}`
}
