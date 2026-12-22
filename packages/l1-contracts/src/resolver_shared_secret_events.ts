import { type Address, type Hex, type PublicClient } from "viem"

import { AccountMetadataRegistryAbi } from "./artifacts.js"
import { type BlockRange, chainOrder, readBlockRange } from "./block_range.js"

/**
 * The handover of the latest `ResolverSharedSecretSealed` that sealed `user`'s shared secret to `resolverOperator`
 * in `range`, or undefined when the range holds none. The handover is public; only the operator's
 * key opens it.
 */
export async function readLatestResolverSharedSecretHandover(
  publicClient: PublicClient,
  registry: Address,
  user: Address,
  resolverOperator: Address,
  range: BlockRange,
): Promise<Hex | undefined> {
  const logs = await readBlockRange(range, (fromBlock, toBlock) =>
    publicClient.getContractEvents({
      address: registry,
      abi: AccountMetadataRegistryAbi,
      eventName: "ResolverSharedSecretSealed",
      args: { user, resolverOperator },
      fromBlock,
      toBlock,
      strict: true,
    }),
  )
  return chainOrder(logs).at(-1)?.args.handover
}

/** A `ResolverSharedSecretSealed` at its place in the chain. */
export type SealedHandover = {
  user: Address
  handover: Hex
  blockNumber: bigint
  logIndex: number
}

/**
 * Every `ResolverSharedSecretSealed` that sealed a shared secret to `resolverOperator` in `range`,
 * in chain order. It reads the range in one query, so the caller bounds the range.
 */
export async function readResolverSharedSecretHandovers(
  publicClient: PublicClient,
  registry: Address,
  resolverOperator: Address,
  range: BlockRange,
): Promise<SealedHandover[]> {
  const logs = await publicClient.getContractEvents({
    address: registry,
    abi: AccountMetadataRegistryAbi,
    eventName: "ResolverSharedSecretSealed",
    args: { resolverOperator },
    fromBlock: range.fromBlock,
    toBlock: range.toBlock,
    strict: true,
  })
  return chainOrder(logs).map((log) => ({
    user: log.args.user,
    handover: log.args.handover,
    blockNumber: log.blockNumber,
    logIndex: log.logIndex,
  }))
}
