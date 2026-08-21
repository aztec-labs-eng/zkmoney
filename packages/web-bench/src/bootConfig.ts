/**
 * Sandbox profile resolution for the bench.
 */

import { fetchConfigProfile, resolveVersion, toContractServiceConfig } from "@obsidion/config-service"
import type { ContractServiceConfig } from "@obsidion/core/types"

export const DEFAULT_PROFILE_URL = "http://localhost:8083/profiles/sandbox.json"

export interface BenchBootConfig {
  nodeUrl: string
  snapshot: ContractServiceConfig
}

export async function resolveBenchConfig(
  profileUrl: string = import.meta.env?.VITE_CONFIG_PROFILE_URL ?? DEFAULT_PROFILE_URL,
  fetchImpl?: typeof fetch,
  versionId: string | undefined = import.meta.env?.VITE_CONFIG_VERSION,
): Promise<BenchBootConfig> {
  const profile = await fetchConfigProfile(profileUrl, {
    fetchImpl,
    expectedNetwork: "sandbox",
    oxideEntryPinCheck: true,
  })
  if (profile.network !== "sandbox") {
    throw new Error(
      `web-bench refuses profile "${profile.profileId}": it is for network "${profile.network}", ` +
        "and this is a sandbox-only benchmarking tool",
    )
  }
  const { version } = resolveVersion(profile, versionId)
  return { nodeUrl: version.nodeUrl, snapshot: toContractServiceConfig(profile, versionId) }
}
