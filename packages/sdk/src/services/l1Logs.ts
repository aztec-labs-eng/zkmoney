import type { Address, PublicClient } from "viem"

/** Per-`getLogs` chunk. 10k is the ceiling public RPCs converge on; over it they reject outright. */
export const L1_LOG_RANGE_BLOCKS = 10_000n

/**
 * Chunks in flight at once. Same-tick requests share one JSON-RPC batch on a batching transport, so
 * this is roughly the chunks per round trip; bounded so a long window never sends one huge batch.
 */
export const L1_LOG_CHUNK_CONCURRENCY = 8

/**
 * `getContractEvents` over an explicit window, split into chunks an RPC serves. The window is the
 * caller's: how far back a scan must reach is a completeness decision, and each reader owns its
 * own. This owns the chunking alone. Logs come back in block order whatever order chunks answer in.
 */
export async function chunkedContractEvents(
  publicClient: PublicClient,
  request: { address: Address | Address[]; abi: unknown; eventName: string; args?: unknown },
  fromBlock: bigint,
  toBlock: bigint,
): Promise<unknown[]> {
  const ranges: { from: bigint; to: bigint }[] = []
  for (let from = fromBlock; from <= toBlock; from += L1_LOG_RANGE_BLOCKS) {
    const chunkEnd = from + L1_LOG_RANGE_BLOCKS - 1n
    ranges.push({ from, to: chunkEnd < toBlock ? chunkEnd : toBlock })
  }
  const chunks: unknown[][] = new Array(ranges.length)
  let next = 0
  // One failed chunk fails the scan; the other workers stop taking chunks.
  let failed = false
  const worker = async () => {
    while (next < ranges.length && !failed) {
      const i = next++
      try {
        chunks[i] = (await publicClient.getContractEvents({
          ...request,
          fromBlock: ranges[i]!.from,
          toBlock: ranges[i]!.to,
        } as never)) as unknown[]
      } catch (err) {
        failed = true
        throw err
      }
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(L1_LOG_CHUNK_CONCURRENCY, ranges.length) }, worker),
  )
  return chunks.flat()
}
