import { type Address, type Hex, type PublicClient, sha256 } from "viem"

import { readResolverOperator } from "./account_metadata_registry.js"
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

/**
 * The public key of `resolverOperator`'s entry: the key of its latest
 * `ResolverOperatorUpdated` in `range`, once its SHA-256 matches the entry's
 * `publicKeyHash`. It throws when the operator has no entry, when the range holds no event
 * of the operator, or when the latest one carries another key.
 */
export async function readOperatorPublicKey(
  publicClient: PublicClient,
  registry: Address,
  resolverOperator: Address,
  range: BlockRange,
): Promise<Hex> {
  const entry = await readResolverOperator(publicClient, registry, resolverOperator)
  if (entry.url === "") {
    throw new Error(`${resolverOperator} has no resolver operator entry in ${registry}`)
  }
  const logs = await readBlockRange(range, (fromBlock, toBlock) =>
    publicClient.getContractEvents({
      address: registry,
      abi: AccountMetadataRegistryAbi,
      eventName: "ResolverOperatorUpdated",
      args: { resolverOperator },
      fromBlock,
      toBlock,
      strict: true,
    }),
  )
  const latest = chainOrder(logs).at(-1)
  if (latest === undefined) {
    throw new Error(
      `no ResolverOperatorUpdated of ${resolverOperator} in ${range.fromBlock}-${range.toBlock}`,
    )
  }
  const keyHash = sha256(latest.args.publicKey)
  if (keyHash.toLowerCase() !== entry.publicKeyHash.toLowerCase()) {
    throw new Error(
      `the public key of ${resolverOperator} hashes to ${keyHash}, not to its entry's hash`,
    )
  }
  return latest.args.publicKey
}
