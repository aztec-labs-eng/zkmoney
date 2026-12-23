/** Reads what the `RelayExecutor` recorded for a request: the relayer that ran it, and its gas payment. */
import { RelayExecutorAbi } from "@aztec-relay/l1-contracts"
import { zeroAddress, type Address, type Hex, type PublicClient } from "viem"

export interface RelayReceipt {
  relayer: Address
  /** What the relayer is paid for the gas, in AZTEC base units. */
  gasPayment: bigint
}

const receiptOf = ([relayer, gasPayment]: readonly [Address, bigint]): RelayReceipt | undefined =>
  relayer === zeroAddress ? undefined : { relayer, gasPayment }

/** The receipt of the request `requestId`, or undefined while no relayer has run it. */
export async function readRelayReceipt(
  l1: Pick<PublicClient, "readContract">,
  executor: Address,
  requestId: Hex,
): Promise<RelayReceipt | undefined> {
  return receiptOf(
    await l1.readContract({
      address: executor,
      abi: RelayExecutorAbi,
      functionName: "receipts",
      args: [requestId],
    }),
  )
}

/** The receipt of each of `requestIds`, in one L1 request. */
export async function readRelayReceipts(
  l1: Pick<PublicClient, "multicall">,
  executor: Address,
  requestIds: readonly Hex[],
): Promise<(RelayReceipt | undefined)[]> {
  if (requestIds.length === 0) return []
  const receipts = await l1.multicall({
    allowFailure: false,
    contracts: requestIds.map((requestId) => ({
      address: executor,
      abi: RelayExecutorAbi,
      functionName: "receipts" as const,
      args: [requestId] as const,
    })),
  })
  return receipts.map(receiptOf)
}
