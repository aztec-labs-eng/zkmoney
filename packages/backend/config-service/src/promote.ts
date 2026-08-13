import { retireVersions } from "./reconcile.ts"
import { type ConfigProfile, parseConfigProfile } from "./schema.ts"

/**
 * Promotion is the cutover: it moves `canonical` and nothing else. Every consumer that has not baked
 * a version pin resolves `canonical` on its next boot, so this one field is what decides what the
 * wallets run — which is why it is a deliberate human action and never a deploy side effect.
 *
 * Rolling back is the same operation pointing at the version that was live before.
 */

export interface PromoteOptions {
  profile: ConfigProfile
  version: string
  keep?: number
  now?: () => Date
}

export interface PromoteResult {
  profile: ConfigProfile
  from: string
  to: string
  action: "promoted" | "unchanged"
  /** Versions the move made prunable: the old canonical is no longer protected by being canonical. */
  retired: string[]
}

export function promoteVersion(options: PromoteOptions): PromoteResult {
  const { profile, version } = options
  // Own keys only — a caller-supplied name must not reach the prototype chain.
  if (!Object.hasOwn(profile.versions, version)) {
    throw new Error(
      `version "${version}" is not in profile "${profile.profileId}" (${Object.keys(profile.versions).join(", ")})`,
    )
  }
  if (profile.canonical === version) {
    return { profile, from: version, to: version, action: "unchanged", retired: [] }
  }

  const versions = structuredClone(profile.versions)
  const retired = retireVersions(versions, version, options.keep)
  return {
    profile: parseConfigProfile({
      ...profile,
      publishedAt: (options.now?.() ?? new Date()).toISOString(),
      canonical: version,
      versions,
    }),
    from: profile.canonical,
    to: version,
    action: "promoted",
    retired,
  }
}
