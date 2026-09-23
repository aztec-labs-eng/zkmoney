import type { OxideEnvTuple } from "@obsidion/core/types"
import type { PublicClient } from "viem"

type BlockReader = Pick<PublicClient, "getBlock" | "getBlockNumber">

/**
 * The first block at or after `timestampSec`, from block headers alone. An L1 scan for a
 * deployment starts where the deployment does, and a header search reaches that block on a node
 * that keeps no historical state, which a `getCode` search does not.
 *
 * Every read error propagates. A node that cannot serve the headers cannot bound the scan, and a
 * bound guessed from a failed read is a window that reports "nothing found" for a deployment it
 * never looked at.
 */
export async function findBlockAtTime(
  publicClient: BlockReader,
  timestampSec: number,
  head: bigint,
): Promise<bigint> {
  const target = BigInt(Math.floor(timestampSec))
  const headBlock = await publicClient.getBlock({ blockNumber: head })
  if (headBlock.timestamp < target) {
    throw new Error(`no block at or after ${target}: head ${head} is older`)
  }
  let low = 0n
  let high = head
  while (low < high) {
    const mid = (low + high) / 2n
    const { timestamp } = await publicClient.getBlock({ blockNumber: mid })
    if (timestamp >= target) high = mid
    else low = mid + 1n
  }
  return low
}

/** Deploy blocks are immutable, so one search per client and deployment serves a whole session. */
const deployBlocks = new WeakMap<object, Map<string, Promise<bigint>>>()

function cached(publicClient: BlockReader, tuple: OxideEnvTuple, search: () => Promise<bigint>) {
  const byPortal = deployBlocks.get(publicClient) ?? new Map<string, Promise<bigint>>()
  deployBlocks.set(publicClient, byPortal)
  const key = tuple.portal.toLowerCase()
  const known = byPortal.get(key)
  if (known) return known
  const found = search().catch((error) => {
    byPortal.delete(key)
    throw error
  })
  byPortal.set(key, found)
  return found
}

/**
 * The L1 window that covers a deployment's whole life: from the block of its `deployedAt` to the
 * head. Every log scan about one deployment — its operator records, its sweeps, its funding
 * transfers — is complete inside this window and cannot be complete in a shorter one.
 */
export async function deploymentScanRange(
  publicClient: BlockReader,
  tuple: OxideEnvTuple,
  head?: bigint,
): Promise<{ fromBlock: bigint; toBlock: bigint }> {
  const toBlock = head ?? (await publicClient.getBlockNumber({ cacheTime: 0 }))
  const deployedAtSec = Date.parse(tuple.deployedAt) / 1000
  const fromBlock = await cached(publicClient, tuple, () =>
    findBlockAtTime(publicClient, deployedAtSec, toBlock),
  )
  return { fromBlock, toBlock }
}
