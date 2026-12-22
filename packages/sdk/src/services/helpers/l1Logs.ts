import type { Address, PublicClient } from "viem"

export const L1_LOG_RANGE_BLOCKS = 10_000n

export const L1_LOG_CHUNK_CONCURRENCY = 8

export async function chunkedContractEvents(
  publicClient: Pick<PublicClient, "getContractEvents">,
  request: { address: Address | Address[]; abi: unknown; eventName: string; args?: unknown },
  fromBlock: bigint,
  toBlock: bigint,
): Promise<unknown[]> {
  if (toBlock - fromBlock >= L1_LOG_RANGE_BLOCKS) {
    try {
      return (await publicClient.getContractEvents({
        ...request,
        fromBlock,
        toBlock,
      } as never)) as unknown[]
    } catch {}
  }
  const ranges: { from: bigint; to: bigint }[] = []
  for (let from = fromBlock; from <= toBlock; from += L1_LOG_RANGE_BLOCKS) {
    const chunkEnd = from + L1_LOG_RANGE_BLOCKS - 1n
    ranges.push({ from, to: chunkEnd < toBlock ? chunkEnd : toBlock })
  }
  const read = (i: number) =>
    publicClient.getContractEvents({
      ...request,
      fromBlock: ranges[i]!.from,
      toBlock: ranges[i]!.to,
    } as never) as Promise<unknown[]>
  const chunks: (unknown[] | undefined)[] = new Array(ranges.length)
  let next = 0
  let refused = false
  const worker = async () => {
    while (next < ranges.length && !refused) {
      const i = next++
      try {
        chunks[i] = await read(i)
      } catch {
        refused = true
      }
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(L1_LOG_CHUNK_CONCURRENCY, ranges.length) }, worker),
  )
  for (let i = 0; i < ranges.length; i++) chunks[i] ??= await read(i)
  return chunks.flat() as unknown[]
}
