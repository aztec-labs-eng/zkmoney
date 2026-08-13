import { z } from "zod"
import {
  type ConfigProfile,
  type ConfigVersion,
  formatProfileIssues,
  parseConfigProfile,
} from "./schema.ts"

/**
 * The baked build config a consumer carries is {profileUrl, version?} — everything else comes from
 * the fetched document. Every failure is fatal: a client that cannot resolve its profile must say so
 * at boot, not degrade to silently-stale config.
 */

export type ConfigProfileErrorCode =
  | "HTTP_ERROR"
  | "NOT_FOUND"
  | "INVALID_PROFILE"
  | "EXPIRED"
  | "VERSION_NOT_FOUND"

export class ConfigProfileError extends Error {
  constructor(
    readonly code: ConfigProfileErrorCode,
    message: string,
  ) {
    super(message)
    this.name = "ConfigProfileError"
  }
}

export interface FetchProfileOptions {
  fetchImpl?: typeof fetch
  now?: () => Date
}

export async function fetchConfigProfile(
  profileUrl: string,
  options: FetchProfileOptions = {},
): Promise<ConfigProfile> {
  const fetchImpl = options.fetchImpl ?? fetch
  const now = options.now ?? (() => new Date())

  let response: Response
  try {
    response = await fetchImpl(profileUrl, { headers: { accept: "application/json" } })
  } catch (e) {
    throw new ConfigProfileError("HTTP_ERROR", `profile fetch failed: ${(e as Error).message}`)
  }
  // A 404 is fatal by design: a torn-down profile must not degrade to cached config.
  if (response.status === 404) {
    throw new ConfigProfileError("NOT_FOUND", `profile not found at ${profileUrl}`)
  }
  if (!response.ok) {
    throw new ConfigProfileError("HTTP_ERROR", `profile fetch returned ${response.status} for ${profileUrl}`)
  }

  let data: unknown
  try {
    data = await response.json()
  } catch (e) {
    throw new ConfigProfileError("INVALID_PROFILE", `profile is not JSON: ${(e as Error).message}`)
  }

  let profile: ConfigProfile
  try {
    profile = parseConfigProfile(data)
  } catch (e) {
    if (e instanceof z.ZodError) {
      throw new ConfigProfileError("INVALID_PROFILE", `schema violations:\n${formatProfileIssues(e)}`)
    }
    throw e
  }

  if (profile.expiresAt && Date.parse(profile.expiresAt) <= now().getTime()) {
    throw new ConfigProfileError(
      "EXPIRED",
      `profile "${profile.profileId}" expired at ${profile.expiresAt}`,
    )
  }
  return profile
}

export interface ResolvedVersion {
  versionId: string
  version: ConfigVersion
}

/** Ids are `v<n>`, so order by the suffix — lexicographic would rank `v9` above `v10`. */
function highestVersionId(profile: ConfigProfile): string {
  let highest: string | undefined
  for (const id of Object.keys(profile.versions)) {
    if (highest === undefined || Number(id.slice(1)) > Number(highest.slice(1))) highest = id
  }
  if (!highest) {
    throw new ConfigProfileError("VERSION_NOT_FOUND", `profile "${profile.profileId}" carries no versions`)
  }
  return highest
}

/**
 * The highest version is the live one, so a deployment cutover is an appended entry the consumer
 * picks up at its next boot. A consumer that must not move underneath itself passes an override.
 */
export function resolveVersion(profile: ConfigProfile, versionIdOverride?: string): ResolvedVersion {
  const versionId = versionIdOverride ?? highestVersionId(profile)
  // Own keys only — a caller-supplied override must not reach the prototype chain.
  const version = Object.hasOwn(profile.versions, versionId)
    ? profile.versions[versionId]
    : undefined
  if (!version) {
    throw new ConfigProfileError(
      "VERSION_NOT_FOUND",
      `version "${versionId}" is not in profile "${profile.profileId}" (${Object.keys(profile.versions).join(", ")})`,
    )
  }
  return { versionId, version }
}
