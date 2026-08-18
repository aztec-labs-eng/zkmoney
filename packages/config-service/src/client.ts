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
  | "UNSUPPORTED_VERSION_SCHEMA"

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
  /**
   * Gate for the advisory oxide-entry pin check, which fetches a URL the DOCUMENT names — I/O that
   * must never happen for a document the caller is about to reject. It therefore runs only when
   * the identity the caller expects matches what the document declares: `expectedProfileId` (and
   * `expectedNetwork`, when given) must equal the document's own values. A caller with no identity
   * expectation — one for which the URL itself is the intent — vouches with
   * `oxideEntryPinCheck: true`; `false` disables the check outright.
   */
  expectedProfileId?: string
  expectedNetwork?: string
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
  // deliberately not awaited (checkOxideEntryPin never rejects). Gated on the caller's identity
  // expectation matching the document — see FetchProfileOptions.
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
 * Advisory oxide-entry pin check, run on every profile fetch so each consumer learns locally when
 * oxide has published since its live version was pinned — the scheduled drift guard alerts, this
 * puts the same fact in the consumer's own log. Warn-only by construction: a publish is not proof
 * anything this consumer relies on moved (a content-identical republish also restamps), and an
 * unreachable or malformed manifest is someone else's loud failure, so every non-comparable state
 * is silence rather than noise. Checks the version `current` names — the advisory is about the
 * live world, not about a consumer's explicit pin.
 */
/** Short: this is a probe, not a dependency. Aborting also settles the socket a hung connection
 *  would otherwise hold, which in a short-lived CLI is the difference between exiting and hanging. */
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
  } finally {
    clearTimeout(expiry)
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
 *
 * An entry whose own `schemaVersion` this build does not speak is tolerated at parse and refused
 * here instead: resolution is where an entry stops being cargo and becomes the config a consumer
 * acts on, and the typed code lets a consumer render "app update required" rather than "corrupt".
 */
export function resolveVersion(profile: ConfigProfile, versionIdOverride?: string): ResolvedVersion {
  const versionId = versionIdOverride ?? profile.current
  // Own keys only — a caller-supplied override must not reach the prototype chain. Presence and
  // validity stay separate questions: NOT_FOUND means the key is absent, while a present slot
  // holding junk (a hand-built profile can hold anything) classifies below like any other entry.
  if (!Object.hasOwn(profile.versions, versionId)) {
    throw new ConfigProfileError(
      "VERSION_NOT_FOUND",
      `version "${versionId}" is not in profile "${profile.profileId}" (${Object.keys(profile.versions).join(", ")})`,
    )
  }
  const version = profile.versions[versionId]
  if (!isSupportedVersion(version)) {
    // The guard is full validation, so this branch classifies WHY: a well-formed marker this
    // build does not know is the app-update case; anything else — a malformed marker, or a
    // hand-built entry whose marker vouches for a shape nothing validated — is just invalid.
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
