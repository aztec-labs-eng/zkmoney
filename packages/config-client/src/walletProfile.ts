// Wallet-side profile boot: fetch, verify identity, resolve the version `current` names, compare
// the bundled zkJWT vkey hash.

import type { ContractServiceConfig } from "@obsidion/core/types"
import { fetchConfigProfile, resolveVersion } from "./client.js"
import type { ConfigProfile, ConfigVersion } from "./schema.js"
import { toContractServiceConfig } from "./toContractServiceConfig.js"

export type WalletProfileErrorCode =
  | "MISSING_CONFIG"
  | "IDENTITY_MISMATCH"
  | "NETWORK_MISMATCH"
  | "UNSUPPORTED_VERSION"

export class WalletProfileError extends Error {
  constructor(
    readonly code: WalletProfileErrorCode,
    message: string,
  ) {
    super(message)
    this.name = "WalletProfileError"
  }
}

export class ProfileNetworkMismatchError extends WalletProfileError {
  constructor(
    readonly profileNetwork: string,
    readonly activeNetwork: string,
    profileId: string,
  ) {
    super(
      "NETWORK_MISMATCH",
      `profile "${profileId}" is for network "${profileNetwork}" but this build is on "${activeNetwork}"`,
    )
    this.name = "ProfileNetworkMismatchError"
  }
}

export interface ResolveWalletProfileInput {
  profileUrl: string | undefined
  expectedProfileId: string | undefined
  /** The build's active network. `ProfileNetwork` values and the `Network` enum's values coincide. */
  network: string
  expectedZkJwtVkeyHash?: string
  expectedRollupVersion?: string
  fetchImpl?: typeof fetch
  now?: () => Date
  timeoutMs?: number
}

export interface WalletProfileBoot {
  profile: ConfigProfile
  versionId: string
  version: ConfigVersion
  snapshot: ContractServiceConfig
  nodeUrl: string
  zkJwtVkeySkew: boolean
}

export async function resolveWalletProfile(
  input: ResolveWalletProfileInput,
): Promise<WalletProfileBoot> {
  const { profileUrl, expectedProfileId } = input
  if (!profileUrl) {
    throw new WalletProfileError(
      "MISSING_CONFIG",
      "a profile URL is required to boot in profile mode",
    )
  }
  if (!expectedProfileId) {
    throw new WalletProfileError(
      "MISSING_CONFIG",
      `an expected profile id is required whenever a profile URL is set (${profileUrl})`,
    )
  }

  const profile = await fetchConfigProfile(profileUrl, {
    fetchImpl: input.fetchImpl,
    now: input.now,
    ...(input.timeoutMs === undefined ? {} : { timeoutMs: input.timeoutMs }),
    expectedProfileId,
    expectedNetwork: input.network,
  })

  // Two mixup axes, two checks, both fatal. `profileId` asks "is this the document this build
  // was built against" — the URL is untrusted config and cannot vouch for itself, while the
  // expected id is baked in and can. It runs FIRST so a wrong document is named as such before
  // the narrower network question.
  if (profile.profileId !== expectedProfileId) {
    throw new WalletProfileError(
      "IDENTITY_MISMATCH",
      `profile at ${profileUrl} identifies as "${profile.profileId}" but this build expects ` +
        `"${expectedProfileId}"`,
    )
  }
  if (profile.network !== input.network) {
    throw new ProfileNetworkMismatchError(profile.network, input.network, profile.profileId)
  }

  if (input.expectedRollupVersion && profile.shared.rollupVersion !== input.expectedRollupVersion) {
    throw new WalletProfileError(
      "UNSUPPORTED_VERSION",
      `profile "${profile.profileId}" is scoped to rollup ${profile.shared.rollupVersion}; this ` +
        `build speaks ${input.expectedRollupVersion}. An app update is required before this ` +
        "profile can be adopted.",
    )
  }

  const { versionId, version } = resolveVersion(profile)

  return {
    profile,
    versionId,
    version,
    snapshot: toContractServiceConfig(profile),
    nodeUrl: version.nodeUrl,
    zkJwtVkeySkew: hasVkeySkew(version, input.expectedZkJwtVkeyHash),
  }
}

function hasVkeySkew(version: ConfigVersion, expected: string | undefined): boolean {
  const served = version.vkeys?.zkJwtVkeyHash
  if (!served || !expected) return false
  return served.toLowerCase() !== expected.toLowerCase()
}
