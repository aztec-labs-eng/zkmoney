/** Reads what the `RelayExecutor` recorded for requests: the relayer that ran each, and its gas payment. */
import { RelayExecutorAbi } from "@aztec-relay/l1-contracts"
import { MULTICALL3_ADDRESS } from "@obsidion/l1-contracts/sipa_sweep_call.js"
import { zeroAddress, type Address, type Hex, type PublicClient } from "viem"

export interface RelayReceipt {
  relayer: Address
  /** What the relayer is paid for the gas, in AZTEC base units. */
  gasPayment: bigint
}

/** The receipt of each of `requestIds`, undefined while no relayer has run it, in one L1 request. */
export async function readRelayReceipts(
  l1: Pick<PublicClient, "multicall">,
  executor: Address,
  requestIds: readonly Hex[],
): Promise<(RelayReceipt | undefined)[]> {
  if (requestIds.length === 0) return []
  const receipts = await l1.multicall({
    allowFailure: false,
    multicallAddress: MULTICALL3_ADDRESS,
    contracts: requestIds.map((requestId) => ({
      address: executor,
      abi: RelayExecutorAbi,
      functionName: "receipts" as const,
      args: [requestId] as const,
    })),
  })
  return receipts.map(([relayer, gasPayment]) =>
    relayer === zeroAddress ? undefined : { relayer, gasPayment },
  )
}
