// Boot config from the config profile: fetch, verify identity, resolve the version `current` names
// (or the one CONFIG_VERSION pins).
//
// Leaf + core imports only, env and fetch injected; the one side effect is the leaf's advisory
// oxide-pin probe (identity-gated, bounded, swallowed, warn-only). The cron's heavy composition
// (wallet, PXE, secrets) stays in jwk-cron.ts so this logic is testable without it.

import {
  ConfigProfileError,
  fetchConfigProfile,
  isL2ContractEntry,
  resolveVersion,
  toContractServiceConfig,
} from "@obsidion/config-service"
import type { ContractServiceConfig } from "@obsidion/core/types"
import { DEFAULT_CONTRACTS } from "@obsidion/core/constants"

export interface ProfileBootEnv {
  CONFIG_PROFILE_URL?: string
  CONFIG_EXPECTED_PROFILE_ID?: string
  /** Pins a version instead of following `current` — for a cron that must not move mid-incident. */
  CONFIG_VERSION?: string
  NETWORK?: string
}

/**
 * The env keys this boot reads, gathered in one place so a composition root cannot forward some
 * and silently drop the rest. Roots pass their own NETWORK, which they resolve with a default.
 */
export function profileBootEnv(env: NodeJS.ProcessEnv, network: string): ProfileBootEnv {
  return {
    CONFIG_PROFILE_URL: env.CONFIG_PROFILE_URL,
    CONFIG_EXPECTED_PROFILE_ID: env.CONFIG_EXPECTED_PROFILE_ID,
    CONFIG_VERSION: env.CONFIG_VERSION,
    NETWORK: network,
  }
}

export interface ProfileBootConfig {
  nodeUrl: string
  network: string
  snapshot: ContractServiceConfig
}

function required(env: ProfileBootEnv, key: "CONFIG_PROFILE_URL" | "CONFIG_EXPECTED_PROFILE_ID") {
  const value = env[key]
  if (!value) {
    throw new Error(`oidc-jwk-cron: ${key} is required — refusing to start`)
  }
  return value
}

export async function resolveProfileBoot(
  env: ProfileBootEnv,
  fetchImpl?: typeof fetch,
): Promise<ProfileBootConfig> {
  const profileUrl = required(env, "CONFIG_PROFILE_URL")
  const expectedProfileId = required(env, "CONFIG_EXPECTED_PROFILE_ID")

  // The leaf's advisory pin probe fires only when this identity pair matches the document — the
  // same pair the checks below enforce fatally.
  const profile = await fetchConfigProfile(profileUrl, {
    fetchImpl,
    expectedProfileId,
    ...(env.NETWORK === undefined ? {} : { expectedNetwork: env.NETWORK }),
  })

  // Two mixup axes, two checks: `network` catches the wrong chain, `profileId` catches the wrong
  // profile on the right chain. The URL is untrusted config and cannot vouch for itself; the
  // expected id comes from the task definition, which can.
  if (profile.network !== env.NETWORK) {
    throw new Error(
      `oidc-jwk-cron: profile "${profile.profileId}" is for network "${profile.network}" but ` +
        `NETWORK is "${env.NETWORK}"`,
    )
  }
  if (profile.profileId !== expectedProfileId) {
    throw new Error(
      `oidc-jwk-cron: profile at ${profileUrl} identifies as "${profile.profileId}" but ` +
        `CONFIG_EXPECTED_PROFILE_ID is "${expectedProfileId}"`,
    )
  }

  const { versionId, version } = resolveVersion(profile, env.CONFIG_VERSION)

  // The cron's whole job is writing to this contract, and a class-only entry is schema-valid — so
  // check for a deployed L2 address here rather than discovering it missing after a wallet boot.
  const registry = version.contracts.oidcKeyRegistry
  if (!registry || !isL2ContractEntry(registry) || !registry.address) {
    throw new ConfigProfileError(
      "INVALID_PROFILE",
      `version "${versionId}" of profile "${profile.profileId}" has no deployed ` +
        `${DEFAULT_CONTRACTS.oidcKeyRegistry} address`,
    )
  }

  // Same override on both resolutions: a pinned boot must not read one version's nodeUrl and
  // another version's contracts.
  return {
    nodeUrl: version.nodeUrl,
    network: profile.network,
    snapshot: toContractServiceConfig(profile, env.CONFIG_VERSION),
  }
}
