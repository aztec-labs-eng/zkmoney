/**
 * Boot config from the profile: fetch, verify identity, resolve the version, follow its oxide
 * pointer for the a1 L1 surface. Env and fetch injected — testable without the database, signers
 * or Express app. Resolution happens ONCE, at boot: an oxide roll or version cutover strands
 * onboarding until the service restarts, and the boot log makes that a one-line diagnosis.
 */

import {
  fetchConfigProfile,
  isL2ContractEntry,
  resolveVersion,
  type ConfigProfile,
  type ConfigVersion,
} from "@obsidion/config-service"
import { Network } from "@obsidion/core/constants"
import { requireNonZeroL1Address } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import type { Address } from "viem"

import { loadOxideManifest } from "./oxideManifest.js"
import { createRetryingFetch } from "./retryingFetch.js"

export interface ProfileBootEnv {
  CONFIG_PROFILE_URL?: string
  CONFIG_EXPECTED_PROFILE_ID?: string
  NETWORK?: string
  /** Optional: pin a version instead of following `current`. */
  CONFIG_VERSION?: string
}

/** Where each value came from. `manifestGitSha` cannot be recovered once the resolver returns, and
 *  the boot event is the only record of which deployment a process is enforcing. */
export interface ProfileProvenance {
  profileId: string
  versionId: string
  network: string
  profileUrl: string
  manifestUrl: string
  manifestGitSha: string
}

export interface ResolvedProfileConfig {
  chainId: bigint
  l1RpcUrl: string
  registry: Address
  factory: Address
  ensDomain: string
  provenance: ProfileProvenance
}

function required(env: ProfileBootEnv, key: keyof ProfileBootEnv): string {
  const value = env[key]
  if (!value) throw new Error(`account-service: ${key} is required — refusing to start`)
  return value
}

/**
 * Which factory a deploying op's initCode must target, mirroring the client's rule: off mainnet
 * the wallet predicts against oxide's manifest factory, on mainnet against the profile's — using
 * the profile's value everywhere would put this service on a different factory than the wallet,
 * which the op allowlist then rejects on every signup. Exported so the rule is testable directly.
 */
export function selectAccountFactory(args: {
  network: Network
  tuple: OxideEnvTuple
  version: ConfigVersion
}): Address {
  if (args.network === Network.MAINNET) {
    const entry = args.version.contracts.accountFactory
    // accountFactory is L1-shaped; the L2 arm has no address to take.
    if (!entry || isL2ContractEntry(entry)) {
      throw new Error("account-service: profile has no L1 accountFactory entry")
    }
    return requireNonZeroL1Address(entry.address, "profile accountFactory") as Address
  }
  return requireNonZeroL1Address(args.tuple.accountFactory, "accountFactory") as Address
}

function assertIdentity(profile: ConfigProfile, env: ProfileBootEnv, profileUrl: string): void {
  // Two mixup axes, two checks: `network` catches the wrong chain, `profileId` catches the wrong
  // profile on the right chain. The URL is untrusted config and cannot vouch for itself.
  if (profile.network !== env.NETWORK) {
    throw new Error(
      `account-service: profile "${profile.profileId}" is for network "${profile.network}" but ` +
        `NETWORK is "${env.NETWORK}"`,
    )
  }
  const expected = required(env, "CONFIG_EXPECTED_PROFILE_ID")
  if (profile.profileId !== expected) {
    throw new Error(
      `account-service: profile at ${profileUrl} identifies as "${profile.profileId}" but ` +
        `CONFIG_EXPECTED_PROFILE_ID is "${expected}"`,
    )
  }
}

export async function resolveProfileConfig(
  env: ProfileBootEnv,
  deps: { fetchImpl?: typeof fetch } = {},
): Promise<ResolvedProfileConfig> {
  const profileUrl = required(env, "CONFIG_PROFILE_URL")
  required(env, "CONFIG_EXPECTED_PROFILE_ID")
  const network = required(env, "NETWORK") as Network

  const fetchImpl = createRetryingFetch({ fetchImpl: deps.fetchImpl })
  // The advisory probe rides the retrying fetch — one probe more than loadOxideManifest's own
  // load, accepted for one fetch seam.
  const profile = await fetchConfigProfile(profileUrl, {
    fetchImpl,
    expectedProfileId: env.CONFIG_EXPECTED_PROFILE_ID,
    expectedNetwork: network,
  })
  assertIdentity(profile, env, profileUrl)

  const { versionId, version } = resolveVersion(profile, env.CONFIG_VERSION)

  const { tuple, chainId: manifestChainId } = await loadOxideManifest({
    manifestUrl: version.oxide.manifestUrl,
    version: version.oxide.stack,
    network,
    expectedGitSha: version.oxide.expectedGitSha,
    fetchImpl,
  })

  // Both sides are normalized to bigint upstream; without this check a testnet profile pointing
  // at a mainnet manifest boots clean.
  const profileChainId = BigInt(profile.shared.l1ChainId)
  if (profileChainId !== manifestChainId) {
    throw new Error(
      `account-service: profile l1ChainId ${profileChainId} disagrees with oxide manifest ` +
        `chainId ${manifestChainId} (${version.oxide.manifestUrl})`,
    )
  }

  // Optional on the tuple — a missing one would otherwise surface deep in a signing path.
  const registry = requireNonZeroL1Address(tuple.registry, "registry") as Address
  const factory = selectAccountFactory({ network, tuple, version })
  const ensDomain = tuple.ensDomain
  if (!ensDomain) {
    throw new Error("account-service: oxide manifest has no ensDomain")
  }

  return Object.freeze({
    chainId: profileChainId,
    l1RpcUrl: version.l1RpcUrl,
    registry,
    factory,
    ensDomain,
    provenance: Object.freeze({
      profileId: profile.profileId,
      versionId,
      network: profile.network,
      profileUrl,
      manifestUrl: version.oxide.manifestUrl,
      manifestGitSha: tuple.gitSha,
    }),
  })
}
