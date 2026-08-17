/**
 * Boot config from the config profile: fetch, verify identity, resolve the version `current` names
 * (or the one CONFIG_VERSION pins), then follow its oxide pointer for the a1 L1 surface.
 *
 * Leaf + core imports only, env and fetch injected — so the whole thing is testable without the
 * service's database, signers or Express app. The one side effect is the leaf's advisory oxide-pin
 * probe: identity-gated, bounded, swallowed, and warn-only.
 *
 * Resolution happens ONCE, at boot. Every consumer copies these values at construction (the L1
 * client, DomainService, the op allowlist, XAuth's boot-fixed ensDomain), so a value that changed
 * later would be read by nobody. The consequence is stated rather than engineered around: an oxide
 * roll or a version cutover strands onboarding until the service restarts, and the boot log is
 * what makes that a one-line diagnosis instead of a silent one.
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
 * Which factory a deploying op's initCode must target, by network.
 *
 * Mirrors the client's own rule: off mainnet oxide ships the factory in its manifest and the wallet
 * predicts against that one, while on mainnet oxide ships none and the address comes from our own
 * deployment via the profile. Enforcing the profile's value everywhere would put this service on a
 * different factory than the wallet on every non-mainnet tier, which the op allowlist then rejects.
 *
 * Exported so the rule is testable directly — a resolver flag to reach it would be a production
 * bypass waiting to be set.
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

  // Gated on the trusted env value, before anything is fetched: the document must not decide
  // whether its own gate applies. Mainnet needs an independently-baked manifest URL/sha pair to
  // check a document against, and this service has none — a profile's own expectedGitSha only
  // confirms itself.
  if (network === Network.MAINNET) {
    throw new Error(
      "account-service: profile mode is not available on mainnet — it needs an independently " +
        "baked manifest URL/gitSha pair before a served document can be trusted there",
    )
  }

  const fetchImpl = createRetryingFetch({ fetchImpl: deps.fetchImpl })
  // The leaf's advisory pin probe is gated on the same identity this boot enforces fatally below;
  // it also rides the retrying fetch, so the manifest is probed once more than loadOxideManifest's
  // own load — accepted: the probe is bounded and swallowed, and sharing the wrapper keeps one
  // fetch seam.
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

  // The profile carries a number and the manifest a decimal string; both are normalized to bigint
  // upstream so this comparison means what it looks like. Without it a testnet profile pointing at a
  // mainnet manifest boots clean.
  const profileChainId = BigInt(profile.shared.l1ChainId)
  if (profileChainId !== manifestChainId) {
    throw new Error(
      `account-service: profile l1ChainId ${profileChainId} disagrees with oxide manifest ` +
        `chainId ${manifestChainId} (${version.oxide.manifestUrl})`,
    )
  }

  // These three are optional on the tuple and nothing upstream requires them, so a missing one would
  // otherwise surface as an undefined address deep in a signing path.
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
