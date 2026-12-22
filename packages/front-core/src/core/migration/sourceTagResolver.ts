import { bestEffort, WalletError } from "@obsidion/core/errors"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { readPortalFreezeBlock } from "@obsidion/sdk"
import type { Address, PublicClient } from "viem"
import { deploymentScanRange } from "../../oxide/deploymentScanRange"
import { RegistryTagResolver } from "../services/RegistryTagResolver"

export function sourceTagResolver(
  client: PublicClient,
  tuple: OxideEnvTuple,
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
  const rollupVersion = BigInt(tuple.rollupVersion)
  let snapshot: Promise<bigint> | undefined
  const resolved = new Map<string, Promise<string | null>>()
  return (tag) => {
    let run = resolved.get(tag)
    if (!run) {
      snapshot ??= deploymentScanRange(client, tuple, head)
        .then((range) => readPortalFreezeBlock(client, tuple.portal as Address, range))
        .then((frozenAt) => frozenAt ?? head)
      run = bestEffort(
        "contact.unavailable",
        snapshot
          .then((block) => resolver.resolveTagAt(tag, rollupVersion, block))
          .catch((error: unknown) => {
            throw new WalletError("contact.unavailable", tag, { cause: error })
          }),
      ).then((address) => address ?? null)
      resolved.set(tag, run)
    }
    return run
  }
}
