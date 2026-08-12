// Wallet-side profile boot: fetch, verify identity, resolve the canonical version, compare the
// bundled zkJWT vkey hash.
//
// Side-effect-free by design — every input is injected, so both composition roots share one
// implementation of the checks and neither reaches into the leaf's internals.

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

/**
 * The one failure a root may recover from: the right document for the wrong session. The profile
 * has nothing to say about a network it does not describe, so booting the registry path is the
 * honest answer. Every other failure is fatal — a torn-down or wrong-identity profile must not boot.
 */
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
  /** The bundled `ZKJWT_VKEY_HASH`. Omit to skip skew detection. */
  expectedZkJwtVkeyHash?: string
  /**
   * The rollup this build's runtime speaks, as a decimal string. The canonical pointer is a
   * one-field edit that moves every client at once, so a version naming a different rollup must
   * not be adopted by a binary compiled against another one.
   */
  expectedRollupVersion?: string
  fetchImpl?: typeof fetch
  now?: () => Date
  timeoutMs?: number
}

export interface WalletProfileBoot {
  /** The raw document: roots read `shared` fields the snapshot does not carry. */
  profile: ConfigProfile
  versionId: string
  version: ConfigVersion
  snapshot: ContractServiceConfig
  nodeUrl: string
  /**
   * The served hash differs from the bundled one. Detection only — boot proceeds, and only the
   * canonical version is compared, so a frozen version without `vkeys` is never a source of skew.
   */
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
  })

  // Two mixup axes, two checks. `profileId` asks "is this the document this build was built
  // against" — the URL is untrusted config and cannot vouch for itself, while the expected id is
  // baked in and can. It runs FIRST so a wrong document is always fatal: only the narrower
  // network question is allowed to degrade to registry mode.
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

  const { versionId, version } = resolveVersion(profile)

  // The toolchain, PXE store and protocol client are compiled in; only the document moves. A
  // version for another rollup would be adopted by a runtime that cannot speak it, so refuse
  // rather than mix a new version with an old binary.
  if (input.expectedRollupVersion && version.rollupVersion !== input.expectedRollupVersion) {
    throw new WalletProfileError(
      "UNSUPPORTED_VERSION",
      `profile "${profile.profileId}" makes version "${versionId}" canonical, which runs rollup ` +
        `${version.rollupVersion}; this build speaks ${input.expectedRollupVersion}. An app ` +
        "update is required before this version can be adopted.",
    )
  }

  return {
    profile,
    versionId,
    version,
    snapshot: toContractServiceConfig(profile),
    nodeUrl: version.nodeUrl,
    zkJwtVkeySkew: hasVkeySkew(version, input.expectedZkJwtVkeyHash),
  }
}

/** Case-insensitive: the schema accepts mixed-case hex, and a case difference is not skew. */
function hasVkeySkew(version: ConfigVersion, expected: string | undefined): boolean {
  const served = version.vkeys?.zkJwtVkeyHash
  if (!served || !expected) return false
  return served.toLowerCase() !== expected.toLowerCase()
}
