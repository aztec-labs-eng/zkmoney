import type { OxideEnvTuple } from "@obsidion/core/types"
import type { PublicClient } from "viem"
import { bestEffort, WalletError } from "../engine/errors"
import type { ChainFacts } from "./chainFacts"

type BlockReader = Pick<PublicClient, "getBlock">

export async function findBlockAtTime(
  publicClient: BlockReader,
  timestampSec: number,
  head: bigint,
): Promise<bigint | undefined> {
  const target = BigInt(timestampSec)
  const headBlock = await publicClient.getBlock({ blockNumber: head })
  if (headBlock.timestamp < target) return undefined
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

export function deploymentStartBlock(
  tuple: Pick<OxideEnvTuple, "deployedAtBlock" | "portal">,
): bigint {
  if (tuple.deployedAtBlock === undefined)
    throw new WalletError(
      "config.invalid",
      `oxide manifest entry for portal ${tuple.portal} names no deployedAtBlock, so no scan can start at its deployment`,
    )
  return BigInt(tuple.deployedAtBlock)
}

export async function deploymentScanRange(
  publicClient: Pick<PublicClient, "getBlockNumber">,
  tuple: Pick<OxideEnvTuple, "deployedAtBlock" | "portal">,
  head?: bigint,
): Promise<{ fromBlock: bigint; toBlock: bigint }> {
  const start = deploymentStartBlock(tuple)
  const toBlock = head ?? (await publicClient.getBlockNumber({ cacheTime: 0 }))
  return { fromBlock: start > toBlock ? toBlock : start, toBlock }
}

export async function rollupScanFloor(
  reads: Pick<ChainFacts, "manifestDeployments">,
  publicClient: PublicClient,
  rollupVersion: string,
): Promise<bigint | undefined> {
  const read = await bestEffort(
    "config.unread",
    Promise.all([reads.manifestDeployments.read(), publicClient.getBlockNumber({ cacheTime: 0 })]),
  )
  if (!read) return undefined
  const [deployments, head] = read
  const tuples = deployments
    .flatMap((deployment) => deployment.bridges.map((bridge) => bridge.tuple))
    .filter((tuple) => tuple.rollupVersion === rollupVersion)
  if (!tuples.length) return undefined
  const starts = await Promise.all(
    tuples.map(async (tuple) => (await deploymentScanRange(publicClient, tuple, head)).fromBlock),
  )
  return starts.reduce((low, start) => (start < low ? start : low))
}
