export type BlockRange = { fromBlock: bigint; toBlock: bigint }

const CHUNK_BLOCKS = 10_000n
const CHUNK_CONCURRENCY = 6

/**
 * Reads the logs of `range` in one query. If the RPC refuses that query, it reads the range in
 * chunks and returns their logs in chunk order.
 */
export async function readBlockRange<T>(
  range: BlockRange,
  read: (fromBlock: bigint, toBlock: bigint) => Promise<T[]>,
): Promise<T[]> {
  if (range.fromBlock > range.toBlock) {
    return []
  }
  try {
    return await read(range.fromBlock, range.toBlock)
  } catch (err) {
    if (range.toBlock - range.fromBlock < CHUNK_BLOCKS) {
      throw err
    }
    return (await readChunks(range, read)).flat()
  }
}

/**
 * Reads each chunk of `range`, at most `CHUNK_CONCURRENCY` at a time, and returns the results in
 * chunk order.
 */
async function readChunks<T>(
  range: BlockRange,
  read: (fromBlock: bigint, toBlock: bigint) => Promise<T>,
): Promise<T[]> {
  const chunks: BlockRange[] = []
  for (let fromBlock = range.fromBlock; fromBlock <= range.toBlock; fromBlock += CHUNK_BLOCKS) {
    const end = fromBlock + CHUNK_BLOCKS - 1n
    chunks.push({ fromBlock, toBlock: end < range.toBlock ? end : range.toBlock })
  }
  const results: T[] = new Array(chunks.length)
  let next = 0
  let failed = false
  const worker = async () => {
    while (!failed && next < chunks.length) {
      const index = next++
      try {
        results[index] = await read(chunks[index]!.fromBlock, chunks[index]!.toBlock)
      } catch (err) {
        failed = true
        throw err
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(CHUNK_CONCURRENCY, chunks.length) }, worker))
  return results
}

/** Orders mined logs by block, then by position in the block, and drops removed ones. */
export function chainOrder<
  L extends { removed: boolean; blockNumber: bigint | null; logIndex: number | null },
>(logs: readonly L[]): (L & { blockNumber: bigint; logIndex: number })[] {
  const mined: (L & { blockNumber: bigint; logIndex: number })[] = []
  for (const log of logs) {
    if (log.removed) {
      continue
    }
    if (log.blockNumber === null || log.logIndex === null) {
      throw new Error("a log range contains an unmined event")
    }
    mined.push(log as L & { blockNumber: bigint; logIndex: number })
  }
  return mined.sort((a, b) =>
    a.blockNumber < b.blockNumber
      ? -1
      : a.blockNumber > b.blockNumber
      ? 1
      : a.logIndex - b.logIndex,
  )
}
