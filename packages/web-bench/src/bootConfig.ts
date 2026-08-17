/**
 * Sandbox profile resolution for the bench.
 *
 * The bench is the one consumer allowed a default profile URL: it cannot benchmark a deployed tier
 * and the config-service host serves the sandbox document locally. Because that default is a real
 * URL rather than a refusal, a pasted staging URL would resolve — so the network assertion below,
 * not the default, is what stops it being acted on.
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
  // Pins a version instead of following `current` — comparing two deployments is bench work.
  versionId: string | undefined = import.meta.env?.VITE_CONFIG_VERSION,
): Promise<BenchBootConfig> {
  // The bench points at a document by URL on purpose (see above), so it vouches for the leaf's
  // advisory pin probe explicitly; the network refusal below still rejects a non-sandbox document.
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
