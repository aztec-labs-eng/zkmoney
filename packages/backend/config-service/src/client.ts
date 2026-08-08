import { z } from "zod"
import {
  type ConfigBand,
  type ConfigProfile,
  type ProfileClass,
  PROFILE_CLASSES,
  formatProfileIssues,
  parseConfigProfile,
} from "./schema.ts"

/**
 * Typed profile consumer. The baked build config a consumer carries is {profileUrl, band?} —
 * everything else comes from the fetched document. Every failure is fatal and typed: a client
 * that cannot resolve its profile must say so at boot, not degrade to silently-stale config.
 */

export type ConfigProfileErrorCode =
  | "HTTP_ERROR"
  | "NOT_FOUND"
  | "INVALID_PROFILE"
  | "CLASS_REFUSED"
  | "EXPIRED"
  | "BAND_NOT_FOUND"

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
  /**
   * Which classes this build accepts. Release builds pass ["production"] (or
   * ["production","staging"] for TestFlight tiers); the default accepts everything and is for
   * dev tooling only. A missing/unknown class parses as "ephemeral", so an unclassified
   * document can never pass a release allow-list.
   */
  allowedClasses?: readonly ProfileClass[]
  fetchImpl?: typeof fetch
  now?: () => Date
}

export async function fetchConfigProfile(
  profileUrl: string,
  options: FetchProfileOptions = {},
): Promise<ConfigProfile> {
  const fetchImpl = options.fetchImpl ?? fetch
  const allowed = options.allowedClasses ?? PROFILE_CLASSES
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
    profile = parseConfigProfile(data, "client")
  } catch (e) {
    if (e instanceof z.ZodError) {
      throw new ConfigProfileError("INVALID_PROFILE", `schema violations:\n${formatProfileIssues(e)}`)
    }
    throw e
  }

  if (!allowed.includes(profile.class)) {
    throw new ConfigProfileError(
      "CLASS_REFUSED",
      `profile "${profile.profileId}" has class "${profile.class}" but this build accepts [${allowed.join(", ")}]`,
    )
  }
  if (profile.expiresAt && Date.parse(profile.expiresAt) <= now().getTime()) {
    throw new ConfigProfileError(
      "EXPIRED",
      `profile "${profile.profileId}" expired at ${profile.expiresAt}`,
    )
  }
  return profile
}

export interface ResolvedBand {
  bandId: string
  band: ConfigBand
}

/** Resolves a band by id, defaulting to the profile's canonical pointer. */
export function resolveBand(profile: ConfigProfile, bandIdOverride?: string): ResolvedBand {
  const bandId = bandIdOverride ?? profile.canonical
  const band = profile.bands[bandId]
  if (!band) {
    throw new ConfigProfileError(
      "BAND_NOT_FOUND",
      `band "${bandId}" is not in profile "${profile.profileId}" (${Object.keys(profile.bands).join(", ")})`,
    )
  }
  return { bandId, band }
}
