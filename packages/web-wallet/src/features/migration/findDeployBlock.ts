import type { Address, PublicClient } from "viem"

function hasCode(code: string | undefined): boolean {
  return code !== undefined && code !== "0x"
}

export async function findDeployBlock(
  publicClient: Pick<PublicClient, "getCode">,
  address: string,
  head: bigint,
): Promise<bigint> {
  const at = async (blockNumber: bigint) =>
    hasCode(await publicClient.getCode({ address: address as Address, blockNumber }))
  if (!(await at(head))) throw new Error(`${address} has no code at block ${head}`)
  let low = 0n
  let high = head
  while (low < high) {
    const mid = (low + high) / 2n
    if (await at(mid)) high = mid
    else low = mid + 1n
  }
  return low
}
