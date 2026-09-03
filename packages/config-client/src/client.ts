import { z } from "zod"
import {
  type ConfigProfile,
  type ConfigVersion,
  VERSION_ENTRY_SCHEMA_VERSION,
  formatProfileIssues,
  isSupportedVersion,
  isVersionSchemaMarker,
  parseConfigProfile,
} from "./schema.js"

/**
 * A consumer's baked config shrinks to {profileUrl, version?}. Every failure is fatal — a client
 * that cannot resolve its profile says so at boot rather than degrading to stale config.
 */

export type ConfigProfileErrorCode =
  | "HTTP_ERROR"
  | "NOT_FOUND"
  | "INVALID_PROFILE"
  | "EXPIRED"
  | "VERSION_NOT_FOUND"
  | "UNSUPPORTED_VERSION_SCHEMA"

export class ConfigProfileError extends Error {
  constructor(readonly code: ConfigProfileErrorCode, message: string) {
    super(message)
    this.name = "ConfigProfileError"
  }
}

export interface FetchProfileOptions {
  fetchImpl?: typeof fetch
  now?: () => Date
  /** Bounds the fetch. A wallet blocked on a hung connection has no way forward. */
  timeoutMs?: number
  /**
   * Gates the advisory pin check: document-named I/O must not fire for a document the caller is
   * about to reject. No identity expectation → vouch with `oxideEntryPinCheck: true`; `false`
   * disables.
   */
  expectedProfileId?: string
  expectedNetwork?: string
  oxideEntryPinCheck?: boolean
}

/** Long enough for a cold CDN edge on a slow phone; short enough that a hang reaches the retry UI. */
export const DEFAULT_PROFILE_FETCH_TIMEOUT_MS = 15_000

/** Drop only the keys a `strictObject` rejected (paths from zod); every other issue still fails. */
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
 * Unknown keys are pruned and the document re-parsed, so a published field addition cannot brick
 * binaries that cannot update; every other violation stays fatal. `parseConfigProfile` stays
 * strict for the authoring gates.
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

  // The deadline covers the BODY too: headers-then-stall is the same hang, and aborting rejects
  // a pending `json()` like a pending fetch.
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
      throw new ConfigProfileError(
        "INVALID_PROFILE",
        `profile is not JSON: ${(e as Error).message}`,
      )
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
      throw new ConfigProfileError(
        "INVALID_PROFILE",
        `schema violations:\n${formatProfileIssues(e)}`,
      )
    }
    throw e
  }

  if (profile.expiresAt && Date.parse(profile.expiresAt) <= now().getTime()) {
    throw new ConfigProfileError(
      "EXPIRED",
      `profile "${profile.profileId}" expired at ${profile.expiresAt}`,
    )
  }

  // Fire-and-forget: no boot latency, no failure mode; identity-gated per FetchProfileOptions.
  const identityMatches =
    (options.expectedProfileId === undefined || options.expectedProfileId === profile.profileId) &&
    (options.expectedNetwork === undefined || options.expectedNetwork === profile.network)
  const identityKnown = options.expectedProfileId !== undefined
  if (
    options.oxideEntryPinCheck !== false &&
    identityMatches &&
    (identityKnown || options.oxideEntryPinCheck === true)
  ) {
    void checkOxideEntryPin(profile, fetchImpl)
  }

  return profile
}

/**
 * Advisory: warns when oxide has published since the live version was pinned. Warn-only by
 * construction — a publish is not proof anything moved, and every non-comparable state is
 * silence. Checks the version `current` names.
 */
/** A probe, not a dependency; aborting also frees the socket a short-lived CLI would hang on. */
const ADVISORY_TIMEOUT_MS = 5_000

export async function checkOxideEntryPin(
  profile: ConfigProfile,
  fetchImpl: typeof fetch = fetch,
  warn: (message: string) => void = console.warn,
): Promise<void> {
  const controller = new AbortController()
  const expiry = setTimeout(() => controller.abort(), ADVISORY_TIMEOUT_MS)
  // In Node an armed timer holds the event loop open; the advisory must never be the last thing
  // keeping a finished process alive. Browsers return a number, hence the guard.
  ;(expiry as { unref?: () => void }).unref?.()
  try {
    const entry = profile.versions[profile.current]
    // An entry schema this build does not speak may not carry an oxide pointer at all.
    if (!entry || !isSupportedVersion(entry)) return
    const oxide = entry.oxide
    const recorded = oxide.expectedEntryTimestamp
    // The epoch instant is the not-yet-recorded sentinel.
    if (Date.parse(recorded) === 0) return
    const response = await fetchImpl(oxide.manifestUrl, {
      headers: { accept: "application/json" },
      signal: controller.signal,
    })
    if (!response.ok) return
    const manifest = (await response.json()) as {
      versions?: Record<string, { current?: { timestamp?: unknown } }>
      deployments?: { portal?: unknown; updatedAt?: unknown }[]
    }
    const pin = oxide.portal ?? oxide.stack
    const live = oxide.portal
      ? manifest?.deployments?.find(
          (d) =>
            typeof d.portal === "string" && d.portal.toLowerCase() === oxide.portal!.toLowerCase(),
        )?.updatedAt
      : manifest?.versions?.[oxide.stack!]?.current?.timestamp
    if (typeof live !== "string" || Number.isNaN(Date.parse(live))) return
    if (Date.parse(live) !== Date.parse(recorded)) {
      warn(
        `[config-client] oxide ${pin} was published ${live}, after profile ` +
          `"${profile.profileId}" version "${profile.current}" pinned ${recorded} — compare the ` +
          "live entry against the pinned deployment before trusting it",
      )
    }
  } catch {
    // Advisory: never surface a failure of the check itself.
  } finally {
    clearTimeout(expiry)
  }
}

export interface ResolvedVersion {
  versionId: string
  version: ConfigVersion
}

/**
 * A cutover is an appended entry plus a moved pointer, picked up next boot; an override pins
 * (and reaches a published-but-not-yet-current version). An unknown-schema entry is refused
 * HERE, typed "app update required" — resolution is where an entry becomes config acted on.
 */
export function resolveVersion(
  profile: ConfigProfile,
  versionIdOverride?: string,
): ResolvedVersion {
  const versionId = versionIdOverride ?? profile.current
  // Own keys only; NOT_FOUND means absent — a junk-filled present slot classifies below.
  if (!Object.hasOwn(profile.versions, versionId)) {
    throw new ConfigProfileError(
      "VERSION_NOT_FOUND",
      `version "${versionId}" is not in profile "${profile.profileId}" (${Object.keys(
        profile.versions,
      ).join(", ")})`,
    )
  }
  const version = profile.versions[versionId]
  if (!isSupportedVersion(version)) {
    // The guard is full validation, so this branch classifies WHY: a well-formed unknown marker
    // is the app-update case; anything else is just invalid.
    const marker = (version as { schemaVersion?: unknown } | null | undefined)?.schemaVersion
    if (isVersionSchemaMarker(marker) && marker !== VERSION_ENTRY_SCHEMA_VERSION) {
      throw new ConfigProfileError(
        "UNSUPPORTED_VERSION_SCHEMA",
        `version "${versionId}" of profile "${profile.profileId}" is entry schema ` +
          `"${marker}"; this build reads "${VERSION_ENTRY_SCHEMA_VERSION}" — an app update is ` +
          "required before it can be used",
      )
    }
    throw new ConfigProfileError(
      "INVALID_PROFILE",
      `version "${versionId}" of profile "${profile.profileId}" is not a valid entry of schema ` +
        `"${VERSION_ENTRY_SCHEMA_VERSION}"`,
    )
  }
  return { versionId, version }
}
