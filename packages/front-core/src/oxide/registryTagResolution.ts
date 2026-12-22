import type { Address, PublicClient } from "viem"
import type { Network } from "@obsidion/sdk"
import type { OxideEnvTuple } from "@obsidion/core/types"

import {
  RegistryTagResolver,
  type RegistryTagResolution,
} from "../core/services/RegistryTagResolver"
import { WalletError } from "../engine/errors"
import { loadOxideManifestTuple } from "./loadOxideManifestTuple"

export interface RegistryTagResolutionOpts {
  publicClient: PublicClient
  manifestUrl: string
  portal: string
  network: Network
  expectedGitSha?: string
  tuple?: OxideEnvTuple
  retiredRollupVersions?: () => Promise<readonly string[]>
}

async function buildResolver(
  opts: RegistryTagResolutionOpts,
): Promise<{ resolver: RegistryTagResolver; currentRollupVersion: bigint }> {
  const tuple =
    opts.tuple ??
    (await loadOxideManifestTuple({
      manifestUrl: opts.manifestUrl,
      portal: opts.portal,
      network: opts.network,
      expectedGitSha: opts.expectedGitSha,
    }))
  if (!tuple.registry || !tuple.accountMetadataRegistry || !tuple.ensDomain) {
    throw new WalletError(
      "config.invalid",
      "oxide manifest lacks the Registry surface " +
        "(registry / accountMetadataRegistry / ensDomain) — " +
        "forward tag resolution requires a dev.json-shaped deployment",
    )
  }
  if (!/^\d+$/.test(tuple.rollupVersion ?? "")) {
    throw new WalletError(
      "config.invalid",
      `oxide manifest has a missing or non-numeric rollupVersion ("${tuple.rollupVersion}") — ` +
        "forward tag resolution needs it to scope the record to the rollup",
    )
  }
  const resolver = new RegistryTagResolver({
    client: opts.publicClient,
    registry: tuple.registry as Address,
    accountMetadataRegistry: tuple.accountMetadataRegistry as Address,
    ensDomain: tuple.ensDomain,
  })
  return { resolver, currentRollupVersion: BigInt(tuple.rollupVersion) }
}

export async function resolveTagViaRegistry(
  tag: string,
  opts: RegistryTagResolutionOpts,
): Promise<RegistryTagResolution> {
  const { resolver, currentRollupVersion } = await buildResolver(opts)
  return resolver.resolveTag(tag, currentRollupVersion, opts.retiredRollupVersions)
}
