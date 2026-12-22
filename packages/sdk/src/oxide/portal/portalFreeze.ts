import type { Address, PublicClient } from "viem"
import { OxidePortalAbi } from "@oxide/l1-contracts/artifacts.js"
import { chunkedContractEvents } from "../../services/helpers/l1Logs.js"

export async function readPortalFreezeBlock(
  publicClient: PublicClient,
  portal: Address,
  range: { fromBlock: bigint; toBlock: bigint },
): Promise<bigint | null> {
  const logs = await chunkedContractEvents(
    publicClient,
    { address: portal, abi: OxidePortalAbi, eventName: "Frozen" },
    range.fromBlock,
    range.toBlock,
  )
  return (logs[0] as { blockNumber: bigint } | undefined)?.blockNumber ?? null
}
