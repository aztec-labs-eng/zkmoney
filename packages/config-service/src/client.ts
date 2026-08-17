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
  /** The advisory oxide-entry pin check runs on every fetch; `false` disables it. */
  oxideEntryPinCheck?: boolean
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

  // Fire-and-forget: the advisory must add no boot latency and no failure mode, so it is
  // deliberately not awaited. checkOxideEntryPin never rejects.
  if (options.oxideEntryPinCheck !== false) void checkOxideEntryPin(profile, fetchImpl)

  return profile
}

/**
 * Advisory oxide-entry pin check, run on every profile fetch so each consumer learns locally when
 * oxide has published since its live version was pinned — the scheduled drift guard alerts, this
 * puts the same fact in the consumer's own log. Warn-only by construction: a publish is not proof
 * anything this consumer relies on moved (a content-identical republish also restamps), and an
 * unreachable or malformed manifest is someone else's loud failure, so every non-comparable state
 * is silence rather than noise. Checks the version `current` names — the advisory is about the
 * live world, not about a consumer's explicit pin.
 */
export async function checkOxideEntryPin(
  profile: ConfigProfile,
  fetchImpl: typeof fetch = fetch,
  warn: (message: string) => void = console.warn,
): Promise<void> {
  try {
    const oxide = profile.versions[profile.current]?.oxide
    if (!oxide) return
    const recorded = oxide.expectedEntryTimestamp
    // The epoch instant is the not-yet-recorded sentinel.
    if (Date.parse(recorded) === 0) return
    const response = await fetchImpl(oxide.manifestUrl, { headers: { accept: "application/json" } })
    if (!response.ok) return
    const manifest = (await response.json()) as {
      versions?: Record<string, { current?: { timestamp?: unknown } }>
    }
    const live = manifest?.versions?.[oxide.stack]?.current?.timestamp
    if (typeof live !== "string" || Number.isNaN(Date.parse(live))) return
    if (Date.parse(live) !== Date.parse(recorded)) {
      warn(
        `[config-service] oxide ${oxide.stack}.current was published ${live}, after profile ` +
          `"${profile.profileId}" version "${profile.current}" pinned ${recorded} — compare the ` +
          "live entry against the pinned deployment before trusting it",
      )
    }
  } catch {
    // Advisory: never surface a failure of the check itself.
  }
}

export interface ResolvedVersion {
  versionId: string
  version: ConfigVersion
}

/**
 * The document names its live version, so a cutover is an appended entry plus a moved pointer that
 * the consumer picks up at its next boot. A consumer that must not move underneath itself passes an
 * override — which is also how a version that is published but not yet current is reachable.
 *
 * `current` is validated as a key of `versions` at parse time, so the not-found path below is
 * reachable only through an override or a hand-built object.
 */
export function resolveVersion(profile: ConfigProfile, versionIdOverride?: string): ResolvedVersion {
  const versionId = versionIdOverride ?? profile.current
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
