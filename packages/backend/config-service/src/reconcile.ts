import {
  type ConfigContractEntry,
  type ConfigProfile,
  type ConfigVersion,
  isL2ContractEntry,
  parseConfigProfile,
} from "./schema.ts"
import {
  assertReleaseComplete,
  type ContractRelease,
  type DeploymentRelease,
  releaseDigest,
} from "./releaseRecords.ts"

/**
 * Reconcile turns one complete release into one profile version. It never touches `canonical`:
 * publishing a version makes it fetchable, not live, so the version can be exercised by a build that
 * pins it before anyone decides to promote. Deriving the content is the point — a version block is
 * thirty fields of addresses and URLs that would otherwise be copied out of deploy logs by hand.
 */

/** How many numeric versions the document keeps. Canonical survives regardless of its age. */
export const DEFAULT_KEEP_VERSIONS = 5

export interface ReconcileOptions {
  profile: ConfigProfile
  release: DeploymentRelease
  keep?: number
  now?: () => Date
}

export interface ReconcileResult {
  profile: ConfigProfile
  versionId: string
  digest: string
  action: "allocated" | "unchanged"
  retired: string[]
}

function numericVersions(profile: ConfigProfile): Array<{ id: string; ordinal: number }> {
  return Object.keys(profile.versions)
    .map((id) => ({ id, ordinal: Number(/^v(\d+)$/.exec(id)?.[1] ?? NaN) }))
    .filter((entry) => Number.isFinite(entry.ordinal))
    .sort((a, b) => a.ordinal - b.ordinal)
}

function nextVersionId(profile: ConfigProfile): string {
  const ordinals = numericVersions(profile).map((entry) => entry.ordinal)
  return `v${Math.max(0, ...ordinals) + 1}`
}

/**
 * The published facts are only ever our own service URLs (`facts/services/*`); everything else on the
 * bus is deploy plumbing. Node and L1 RPC URLs are third-party endpoints and the Google client id is
 * a repo setting, so they stay whatever the cloned version said — no deploy can move them.
 */
function overlayServiceUrls(version: ConfigVersion, release: DeploymentRelease): ConfigVersion {
  const facts = release.components.infra?.facts
  if (!facts) return version
  return {
    ...version,
    accountServiceUrl: facts["services/account-service/url"] ?? version.accountServiceUrl,
    zkmoneyApiUrl: facts["services/zkmoney-api/url"] ?? version.zkmoneyApiUrl,
  }
}

/**
 * A release entry carries deploy evidence the client has no use for: `artifactHash` proves what code
 * is at the address, `recordedAt` is bookkeeping. Neither is client config, so neither is projected.
 * `meta` runs the other way — it is consumer-owned config with no other home (the ClaimFPC policy
 * manifest), so a redeploy of the same contract must not silently drop it.
 */
function projectContract(
  name: string,
  result: ContractRelease,
  previous?: ConfigContractEntry,
): ConfigContractEntry {
  if (result.classId) {
    const meta = previous && isL2ContractEntry(previous) ? previous.meta : undefined
    return {
      classId: result.classId,
      ...(result.address ? { address: result.address } : {}),
      ...(meta ? { meta } : {}),
    }
  }
  if (!result.address) throw new Error(`contract release ${name} has neither an address nor a classId`)
  /**
   * An L2 entry the wallet cannot verify is worse than no entry: it would carry a new address under
   * the class id the previous deployment had. Refuse by name rather than inheriting a class that may
   * no longer describe the code at that address — the deploy has to record the class id it deployed.
   */
  if (previous && isL2ContractEntry(previous)) {
    throw new Error(
      `${name} was deployed to a new address with no class id recorded; the previous version's class ` +
        `id may not describe it. Record the class id at deploy time, or the profile cannot be verified.`,
    )
  }
  return { address: result.address }
}

function composeVersion(profile: ConfigProfile, release: DeploymentRelease, digest: string): ConfigVersion {
  const baseline = structuredClone(profile.versions[profile.canonical])
  let version = release.plan?.infra ? overlayServiceUrls(baseline, release) : baseline
  const deployed = Object.entries(release.components.contracts)
  if (deployed.length > 0) {
    version = {
      ...version,
      contracts: {
        ...version.contracts,
        ...Object.fromEntries(
          deployed.map(([name, result]) => [name, projectContract(name, result, version.contracts[name])]),
        ),
      },
    }
  }
  return {
    ...version,
    gitSha: release.sourceCommit,
    releaseEnv: release.target,
    releaseDigest: digest,
  }
}

/**
 * Keep the newest `keep` numeric versions, plus canonical however old it is — retiring what a
 * consumer is currently booting from would break every client that has not restarted. Non-numeric
 * ids are left alone: they are deliberate names, not an allocation sequence.
 */
export function retireVersions(
  versions: Record<string, ConfigVersion>,
  canonical: string,
  keep: number = DEFAULT_KEEP_VERSIONS,
): string[] {
  const ordered = Object.keys(versions)
    .map((id) => ({ id, ordinal: Number(/^v(\d+)$/.exec(id)?.[1] ?? NaN) }))
    .filter((entry) => Number.isFinite(entry.ordinal))
    .sort((a, b) => b.ordinal - a.ordinal)
  const retired = ordered.slice(keep).map((entry) => entry.id).filter((id) => id !== canonical)
  for (const id of retired) delete versions[id]
  return retired.sort()
}

/** Pure: compose the next document. The caller decides whether to write it. */
export function reconcileProfile(options: ReconcileOptions): ReconcileResult {
  const release = assertReleaseComplete(options.release)
  const { profile } = options
  if (release.profileId !== profile.profileId) {
    throw new Error(`release profile ${release.profileId} does not match document ${profile.profileId}`)
  }
  if (release.network !== profile.network) {
    throw new Error(`release network ${release.network} does not match profile network ${profile.network}`)
  }
  const digest = releaseDigest(release)

  const existing = Object.entries(profile.versions).find(
    ([, version]) => version.releaseDigest === digest && version.gitSha === release.sourceCommit,
  )
  if (existing) {
    return { profile, versionId: existing[0], digest, action: "unchanged", retired: [] }
  }

  const versionId = nextVersionId(profile)
  const versions = { ...structuredClone(profile.versions), [versionId]: composeVersion(profile, release, digest) }
  const retired = retireVersions(versions, profile.canonical, options.keep)
  const next = parseConfigProfile({
    ...profile,
    publishedAt: (options.now?.() ?? new Date()).toISOString(),
    gitSha: release.sourceCommit,
    versions,
  })
  return { profile: next, versionId, digest, action: "allocated", retired }
}
