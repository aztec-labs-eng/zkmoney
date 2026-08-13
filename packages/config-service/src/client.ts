import { z } from "zod"
import {
  type ConfigProfile,
  type ConfigVersion,
  formatProfileIssues,
  parseConfigProfile,
} from "./schema.js"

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
  /** Bounds the fetch. A wallet blocked on a hung connection has no way forward. */
  timeoutMs?: number
}

/**
 * Long enough for a cold CDN edge on a slow phone connection, short enough that a hung socket
 * reaches the caller's retry affordance rather than sitting behind a splash screen.
 */
export const DEFAULT_PROFILE_FETCH_TIMEOUT_MS = 15_000

/**
 * Drop the keys a `strictObject` rejected, using the paths zod reported. Only unrecognized keys are
 * removed — every other issue still fails.
 */
type UnrecognizedKeys = Extract<z.ZodError["issues"][number], { code: "unrecognized_keys" }>

const isUnrecognizedKeys = (issue: z.ZodError["issues"][number]): issue is UnrecognizedKeys =>
  issue.code === "unrecognized_keys"

function withoutUnknownKeys(data: unknown, error: z.ZodError): unknown | undefined {
  if (!error.issues.every(isUnrecognizedKeys)) return undefined
  const pruned = structuredClone(data)
  for (const issue of error.issues.filter(isUnrecognizedKeys)) {
    let target = pruned as Record<string, unknown> | undefined
    for (const step of issue.path) {
      target = target?.[step as string] as Record<string, unknown> | undefined
    }
    if (!target) continue
    for (const key of issue.keys) delete target[key]
  }
  return pruned
}

/**
 * Documents arrive at binaries that cannot be updated on demand, so a published field a build
 * predates must not stop it booting: unknown keys are pruned and the document re-parsed, while
 * every other violation stays fatal. `parseConfigProfile` itself stays strict — the authoring
 * gates (validate, publish, the host loader) are where new keys get caught.
 */
function parseWireProfile(data: unknown): ConfigProfile {
  try {
    return parseConfigProfile(data)
  } catch (e) {
    if (!(e instanceof z.ZodError)) throw e
    const pruned = withoutUnknownKeys(data, e)
    if (pruned === undefined) throw e
    return parseConfigProfile(pruned)
  }
}

export async function fetchConfigProfile(
  profileUrl: string,
  options: FetchProfileOptions = {},
): Promise<ConfigProfile> {
  const fetchImpl = options.fetchImpl ?? fetch
  const now = options.now ?? (() => new Date())
  const timeoutMs = options.timeoutMs ?? DEFAULT_PROFILE_FETCH_TIMEOUT_MS

  // A connection that is accepted and never answered would otherwise leave the promise pending
  // forever, and every caller renders a loading state until it settles. The deadline covers the
  // BODY too: headers-then-stall is the same hang, and aborting the signal rejects a pending
  // `json()` the way it rejects a pending fetch.
  const controller = new AbortController()
  const expiry = setTimeout(() => controller.abort(), timeoutMs)
  const timedOut = (e: unknown) =>
    controller.signal.aborted ? `no response within ${timeoutMs}ms` : (e as Error).message

  let data: unknown
  try {
    const response = await fetchImpl(profileUrl, {
      headers: { accept: "application/json" },
      signal: controller.signal,
    })
    // A 404 is fatal by design: a torn-down profile must not degrade to cached config.
    if (response.status === 404) {
      throw new ConfigProfileError("NOT_FOUND", `profile not found at ${profileUrl}`)
    }
    if (!response.ok) {
      throw new ConfigProfileError(
        "HTTP_ERROR",
        `profile fetch returned ${response.status} for ${profileUrl}`,
      )
    }
    try {
      data = await response.json()
    } catch (e) {
      if (controller.signal.aborted) throw e
      throw new ConfigProfileError("INVALID_PROFILE", `profile is not JSON: ${(e as Error).message}`)
    }
  } catch (e) {
    if (e instanceof ConfigProfileError) throw e
    throw new ConfigProfileError("HTTP_ERROR", `profile fetch failed: ${timedOut(e)}`)
  } finally {
    clearTimeout(expiry)
  }

  let profile: ConfigProfile
  try {
    profile = parseWireProfile(data)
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
