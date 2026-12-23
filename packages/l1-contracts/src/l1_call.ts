import type { Address, Hex } from "viem"

/** An L1 call: the contract, and the calldata with its selector. */
export interface L1Call {
  to: Address
  data: Hex
}
