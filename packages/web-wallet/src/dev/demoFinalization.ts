import { encodeFunctionData, keccak256, type Address, type Hex } from "viem"
import type { FinalizationBuilder } from "@obsidion/wallet-features/flows/withdraw/selfFinalize"

const WITHDRAW_ABI = [
  {
    type: "function",
    name: "withdraw",
    stateMutability: "nonpayable",
    inputs: [{ name: "withdrawalId", type: "bytes32" }],
    outputs: [],
  },
] as const

export function demoFinalizationBuilder(portal: Address): FinalizationBuilder {
  return async (burnTxHash: Hex) => {
    const withdrawalId = keccak256(burnTxHash)
    return {
      to: portal,
      data: encodeFunctionData({ abi: WITHDRAW_ABI, args: [withdrawalId] }),
      withdrawalId,
    }
  }
}
