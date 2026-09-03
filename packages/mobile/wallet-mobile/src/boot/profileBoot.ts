/**
 * The app tree's boot: fetch the profile, verify identity, derive the runtime values this device
 * dials. `toDeviceUrl` must reach the URLs the VERSION carries, not just the profile URL; and the
 * release guards re-run here because config.ts's module-load guards cannot see a version arriving
 * over HTTP.
 */

import {
  resolveWalletProfile,
  type ConfigProfile,
  type WalletProfileBoot,
} from "@obsidion/config-client"
import { GENERATIONS, Network, ZKJWT_VKEY_HASH } from "@obsidion/core/constants"
import type { ContractServiceConfig, OxideEnvProfile } from "@obsidion/core/types"

import {
  ALLOW_DEV_MANIFEST_IN_RELEASE,
  CONFIG_EXPECTED_PROFILE_ID,
  CONFIG_PROFILE_URL,
  NETWORK,
  OXIDE_ENV_EXPLICIT,
  OXIDE_ENV_OVERRIDE,
  PROFILE_MODE,
  setOxideEnvProfile,
  toDeviceUrl,
} from "../config"
import { OXIDE_VERSION_ALLOWLIST } from "@obsidion/core/constants"
import { logger } from "@/utils/logger"

export interface MobileProfileBoot {
  /** The fetched document, verbatim: the values below derive from it and never write into it. */
  profile: ConfigProfile
  versionId: string
  /** Addresses + class ids for `ContractServiceOptions.config`, carrying the pointer below. */
  snapshot: ContractServiceConfig
  nodeUrl: string
  /** The one manifest authority — seeded into the config accessor, passed as the service option. */
  oxideProfile: OxideEnvProfile
  zkJwtVkeySkew: boolean
}

export interface ResolveProfileBootInput {
  fetchImpl?: typeof fetch
  now?: () => Date
  /** Defaults to the build's `__DEV__`. A release tier arms the manifest guards. */
  isDev?: boolean
}

/** Metro inlines `__DEV__`; reading it off globalThis keeps this module importable under Node. */
function isDevBuild(): boolean {
  return (globalThis as { __DEV__?: boolean }).__DEV__ === true
}

/**
 * The rollup this binary speaks. `GENERATIONS` is testnet-shaped and cannot answer for mainnet,
 * so the version goes ungated there rather than checked against the wrong number.
 */
function compiledRollupVersion(): string | undefined {
  if (NETWORK === Network.MAINNET) return undefined
  const canonical = GENERATIONS.find((g) => g.status === "canonical")
  if (!canonical)
    throw new Error("No canonical generation is compiled in — cannot verify a version.")
  return String(canonical.version)
}

/** The version's pointer, localized. A copy — the snapshot the leaf built stays untouched. */
function versionOxidePointer(boot: WalletProfileBoot): OxideEnvProfile {
  const oxide = boot.snapshot.oxide
  if (!oxide) {
    throw new Error(
      `profile "${boot.profile.profileId}" version "${boot.versionId}" has no oxide pointer — ` +
        "token, portal and tag resolution all read it",
    )
  }
  return { ...oxide, manifestUrl: toDeviceUrl(oxide.manifestUrl) }
}

/**
 * Release-guard invariants against the resolved pointer: parity-verified stream, no dev/sandbox
 * manifest in release, same-sha pin on mainnet.
 */
function assertPointerUsable(oxide: OxideEnvProfile, isDev: boolean): void {
  if (!oxide.portal && !OXIDE_VERSION_ALLOWLIST.includes(oxide.version)) {
    throw new Error(
      `The config profile selects oxide stream "${oxide.version}", which is not a parity-verified ` +
        `oxide stream (${OXIDE_VERSION_ALLOWLIST.join(", ")}). Its deployed bytecode is not what ` +
        `this build's class IDs describe.`,
    )
  }
  if (
    !isDev &&
    !ALLOW_DEV_MANIFEST_IN_RELEASE &&
    (oxide.manifestUrl.includes("dev.json") || oxide.manifestUrl.includes("sandbox.json"))
  ) {
    throw new Error(
      `The config profile resolves the oxide manifest to ${oxide.manifestUrl} — dev.json must ` +
        "never ship in a released binary, and local sandbox.json must not ship either.",
    )
  }
  if (NETWORK === Network.MAINNET && !oxide.expectedGitSha) {
    throw new Error(
      "A mainnet config profile must pin oxide's expectedGitSha. Without it the manifest gate " +
        "degrades to schema-only and would accept a manifest from a different, incompatible " +
        "deploy cut.",
    )
  }
  // A document naming both the manifest and its sha would make the same-sha gate confirm itself;
  // the baked pair is the independent side, so the version must agree with it, not replace it.
  if (NETWORK === Network.MAINNET && OXIDE_ENV_OVERRIDE) {
    const baked = OXIDE_ENV_OVERRIDE
    if (oxide.manifestUrl !== baked.manifestUrl || oxide.expectedGitSha !== baked.expectedGitSha) {
      throw new Error(
        `A mainnet config profile must name the manifest this build pins. Profile says ` +
          `${oxide.manifestUrl} @ ${oxide.expectedGitSha}; the build pins ${baked.manifestUrl} @ ` +
          `${baked.expectedGitSha}.`,
      )
    }
  }
}

/**
 * The profile the app tree boots from; every failure throws and the boot gate renders a retry.
 * Pure w.r.t. the oxide accessor — the caller seeds it once this result is the one it mounts, so
 * an abandoned attempt cannot leave its pointer installed behind the winner's.
 */
export async function resolveProfileBoot(
  input: ResolveProfileBootInput = {},
): Promise<MobileProfileBoot> {
  if (!PROFILE_MODE) {
    throw new Error(
      "EXPO_PUBLIC_CONFIG_PROFILE_URL is not set — the wallet boots from a config profile and " +
        "has no other address source.",
    )
  }
  const isDev = input.isDev ?? isDevBuild()

  const boot: WalletProfileBoot = await resolveWalletProfile({
    profileUrl: CONFIG_PROFILE_URL,
    expectedProfileId: CONFIG_EXPECTED_PROFILE_ID || undefined,
    network: NETWORK,
    expectedZkJwtVkeyHash: ZKJWT_VKEY_HASH,
    // The toolchain, PXE store prefix and boot path all come from the compiled canonical
    // generation, so a version running another rollup cannot be adopted by this binary.
    expectedRollupVersion: compiledRollupVersion(),
    fetchImpl: input.fetchImpl,
    now: input.now,
  })

  if (boot.zkJwtVkeySkew) {
    logger.error(
      `[profileBoot] zkJWT vkey skew: profile "${boot.profile.profileId}" serves ` +
        `${boot.version.vkeys?.zkJwtVkeyHash}, this build bundles ${ZKJWT_VKEY_HASH}`,
    )
  }

  // A hand-picked selector wins; otherwise the version decides — either way ONE object reaches
  // the accessor, the snapshot and the service option. Mainnet always takes the version's pointer
  // and proves it against the baked pair; installing the baked one would compare it with itself.
  const oxideProfile =
    NETWORK !== Network.MAINNET && OXIDE_ENV_EXPLICIT && OXIDE_ENV_OVERRIDE
      ? OXIDE_ENV_OVERRIDE
      : versionOxidePointer(boot)
  assertPointerUsable(oxideProfile, isDev)
  // An env-pinned foreign stream splits token and contract addresses across generations — say so.
  if (boot.snapshot.oxide && oxideProfile.version !== boot.snapshot.oxide.version) {
    logger.warn(
      `[profileBoot] oxide stream "${oxideProfile.version}" is pinned by env while version ` +
        `"${boot.versionId}" describes "${boot.snapshot.oxide.version}" — the token and the ` +
        "contract addresses come from different generations",
    )
  }

  return {
    profile: boot.profile,
    versionId: boot.versionId,
    snapshot: { ...boot.snapshot, oxide: oxideProfile },
    nodeUrl: toDeviceUrl(boot.nodeUrl),
    oxideProfile,
    zkJwtVkeySkew: boot.zkJwtVkeySkew,
  }
}
