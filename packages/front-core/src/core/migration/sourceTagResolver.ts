/**
 * Checks a tag a source rollup's transfer claims for its counterparty. The account's record now names
 * the rollup it moved to, so the address it held on the source comes from the record's history.
 */
import type { OxideEnvTuple } from "@obsidion/core/types"
import type { Address, PublicClient } from "viem"
import { deploymentScanRange } from "../../oxide/deploymentScanRange"
import { RegistryTagResolver } from "../services/RegistryTagResolver"

/**
 * The L2 address each tag's account held on `tuple`'s rollup, once per tag. Undefined when the
 * deployment names no registry or wire domain. `deployments` are the manifest's other entries: the
 * history starts at the first one on the same metadata registry.
 */
export function sourceTagResolver(
  client: PublicClient,
  tuple: OxideEnvTuple,
  deployments: readonly OxideEnvTuple[],
  head: bigint,
): ((tag: string) => Promise<string | null>) | undefined {
  const { registry, accountMetadataRegistry, ensDomain } = tuple
  if (!registry || !accountMetadataRegistry || !ensDomain) return undefined
  const resolver = new RegistryTagResolver({
    client,
    registry: registry as Address,
    accountMetadataRegistry: accountMetadataRegistry as Address,
    ensDomain,
  })
  const range = async () => {
    const ranges = await Promise.all(
      [tuple, ...deployments]
        .filter(
          (t) => t.accountMetadataRegistry?.toLowerCase() === accountMetadataRegistry.toLowerCase(),
        )
        .map((t) => deploymentScanRange(client, t, head)),
    )
    const fromBlock = ranges.reduce((min, r) => (r.fromBlock < min ? r.fromBlock : min), head)
    return { fromBlock, toBlock: head }
  }
  const rollupVersion = BigInt(tuple.rollupVersion)
  const resolved = new Map<string, Promise<string | null>>()
  return (tag) => {
    let run = resolved.get(tag)
    if (!run) {
      run = range().then((r) => resolver.resolveTagOnRollup(tag, rollupVersion, r))
      resolved.set(tag, run)
      run.catch(() => resolved.delete(tag))
    }
    return run
  }
}
