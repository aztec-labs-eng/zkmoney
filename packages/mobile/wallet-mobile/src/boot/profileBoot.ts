/**
 * Profile-mode boot for the app tree: fetch the config profile, verify identity, and derive the
 * runtime values this device dials.
 *
 * Two jobs only this layer can do. `toDeviceUrl` has to reach the node and manifest URLs the
 * version carries, not just the profile URL — a phone that rewrites only the pointer it was handed
 * then dials its own ports 8080/8082. And the release guards in config.ts run at module load, where
 * a version that arrives over HTTP is invisible, so the same invariants are re-checked here against
 * the pointer the app will actually use.
 */

import {
  ProfileNetworkMismatchError,
  resolveWalletProfile,
  type ConfigProfile,
  type WalletProfileBoot,
} from "@obsidion/config-service"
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
 * The rollup this binary's runtime speaks, where the compiled generation describes the target.
 * `GENERATIONS` is testnet-shaped, so it cannot answer for mainnet, whose rollup differs; the
 * version goes ungated there rather than checked against the wrong number, until generations become
 * network-scoped. Anywhere it can answer, a missing entry is a build defect.
 */
function compiledRollupVersion(): string | undefined {
  if (NETWORK === Network.MAINNET) return undefined
  const canonical = GENERATIONS.find((g) => g.status === "canonical")
  if (!canonical) throw new Error("No canonical generation is compiled in — cannot verify a version.")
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
 * The release-guard invariants, re-run against the resolved pointer: a parity-verified stream, no
 * dev/sandbox manifest in a released binary, and a same-sha pin on mainnet. The identity pair alone
 * would admit a document pointing at a stream this build's class ids do not describe.
 */
function assertPointerUsable(oxide: OxideEnvProfile, isDev: boolean): void {
  if (!OXIDE_VERSION_ALLOWLIST.includes(oxide.version)) {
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
  // A document that named both the manifest and the sha that manifest reports would make the
  // same-sha gate confirm itself. On mainnet the operator's baked pair is the independent side, so
  // the version has to agree with it rather than replace it.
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
 * The profile the app tree boots from, or `null` for the address-registry path — no profile URL,
 * or a profile describing another network, a build misconfiguration to warn past rather than brick
 * a funded wallet over. Every other failure throws: a torn-down or wrong-identity profile must not
 * boot.
 *
 * Pure with respect to the oxide accessor: the caller seeds it with `oxideProfile` once it has
 * decided this result is the one it will mount, so an attempt the gate abandoned cannot leave its
 * pointer installed behind the winner's.
 */
export async function resolveProfileBoot(
  input: ResolveProfileBootInput = {},
): Promise<MobileProfileBoot | null> {
  if (!PROFILE_MODE) return null
  const isDev = input.isDev ?? isDevBuild()

  let boot: WalletProfileBoot
  try {
    boot = await resolveWalletProfile({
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
  } catch (e) {
    if (!(e instanceof ProfileNetworkMismatchError)) throw e
    // Degrading needs somewhere to degrade TO. A build whose env selects no oxide pointer (a
    // sandbox or mainnet profile build) has no registry-mode authority at all, so the mismatch
    // stays fatal rather than booting a wallet that throws on its first tag lookup.
    if (!OXIDE_ENV_OVERRIDE) throw e
    logger.warn(`[profileBoot] ${e.message} — booting from the address registry instead`)
    return null
  }

  if (boot.zkJwtVkeySkew) {
    logger.error(
      `[profileBoot] zkJWT vkey skew: profile "${boot.profile.profileId}" serves ` +
        `${boot.version.vkeys?.zkJwtVkeyHash}, this build bundles ${ZKJWT_VKEY_HASH}`,
    )
  }

  // A hand-picked selector still wins, like every other EXPO_PUBLIC_ override; otherwise the
  // version decides. Either way ONE object reaches the accessor, the snapshot and the service
  // option. Mainnet always takes the version's pointer, then proves it against the operator's baked
  // pair below. Letting an env selector install the baked one instead would make that check compare
  // the override with itself, and the baked mainnet stream defaults to the FROZEN generation —
  // which would put the frozen oxide stack under the canonical contracts the wallet just booted.
  const oxideProfile =
    NETWORK !== Network.MAINNET && OXIDE_ENV_EXPLICIT && OXIDE_ENV_OVERRIDE
      ? OXIDE_ENV_OVERRIDE
      : versionOxidePointer(boot)
  assertPointerUsable(oxideProfile, isDev)
  // An env-pinned stream that is not the version's resolves the token from one generation while
  // every contract address comes from another. Deliberate when someone pinned it; worth saying out
  // loud.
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
