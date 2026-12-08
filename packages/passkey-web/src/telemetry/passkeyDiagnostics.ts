/**
 * The snapshot a passkey refusal or failure sheet copies or sends: the device as the page reads it,
 * the request the attempt made, how it ended, what the answer said, and what the browser says it
 * can do. Built from what the ceremony already parsed. It never holds an id, a key, a signature, a
 * user handle or PRF output: the request's salts and credential ids become a shape and a count, and
 * the answer's PRF results become byte lengths.
 */

import { WalletError, bestEffort } from "@obsidion/core/errors"
import {
  type DevicePosture,
  type TouchSnapshot,
  iosBehindMacUserAgent,
  isIosDevice,
} from "../browser/devicePosture.js"
import type { BrowserFamily, OsFamily, UserAgentInfo } from "../browser/userAgentInfo.js"
import type {
  CeremonyClock,
  PasskeyAnswerEvidence,
  PasskeyAssertRequest,
  PasskeyAttachment,
  PasskeyCreateRequest,
  PasskeyHint,
  PasskeyPrfShape,
  PasskeyResidentKey,
} from "../ceremony/passkeyCeremony.js"
import { providerSlugFor } from "../rules/passkeyProviders.js"
import { type PasskeyClassification, prfRequestedFor } from "./passkeyTelemetry.js"
import {
  PASSKEY_ERROR_NAMES,
  type PasskeyCeremonyKind,
  type PasskeyFlow,
  type PasskeyOutcome,
  type PasskeyPrfRequested,
  type PasskeyProvider,
  type PasskeyReason,
  type PasskeyRoute,
} from "./passkeyTelemetryVocabulary.js"

export const PASSKEY_DIAGNOSTICS_VERSION = 1

/** A capability read: its value, or why there is none; `pending` until the read answers. */
export type PasskeyCapabilityRead<T> =
  | { state: "read"; value: T }
  | { state: "absent" | "timeout" | "failed" | "pending" }

export type PasskeyCapabilities = {
  /** `PublicKeyCredential.getClientCapabilities()`, its boolean entries only. */
  clientCapabilities: PasskeyCapabilityRead<Record<string, boolean>>
  /** `PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable()`. */
  platformAuthenticator: PasskeyCapabilityRead<boolean>
}

export type PasskeyDiagnostics = {
  version: typeof PASSKEY_DIAGNOSTICS_VERSION
  /** Short and random; the user quotes it, and support finds the report by it. */
  reference: string
  /** ISO time the snapshot was taken. */
  takenAt: string
  device: {
    userAgent: string
    os: OsFamily
    osVersion: string
    browser: BrowserFamily
    browserVersion: string
    /** Client Hints supplied the platform, its version or the browser. */
    clientHints: boolean
    maxTouchPoints?: number
    posture: DevicePosture
    isIosDevice: boolean
    iosBehindMacUserAgent: boolean
  }
  /** The attempt the request belonged to; absent when nothing was attempted on this page. */
  attempt?: { ceremony: PasskeyCeremonyKind; flow?: PasskeyFlow }
  /** The attempt's latest request; absent when it ended before asking the browser. */
  request?: {
    kind: "create" | "get"
    /** How the answer was reached, read as the `passkey_ceremony` row reads it. */
    route: PasskeyRoute
    /** Creation only: the authenticator class asked for. */
    attachment?: PasskeyAttachment
    /** Creation only. */
    residentKey?: PasskeyResidentKey
    hints: PasskeyHint[]
    /** Assertion only: the transports named for the allowed credentials. */
    transports: string[]
    /** Assertion only: how many credentials the request named. */
    allowCredentials: number
    prf: PasskeyPrfRequested
  }
  outcome: {
    outcome?: PasskeyOutcome
    reason?: PasskeyReason
    /** The thrown value's name, and the message of a browser exception. */
    error?: { name: string; message?: string }
    /** A refusal's code, or its class where it has no code, and its kind where it carries one. */
    refusal?: { class: string; kind?: string }
    /** Whether `request` and `response` belong to this outcome, not to an earlier attempt. */
    sameError: boolean
  }
  /** What the answer said; absent when no request was answered. */
  response?: {
    provider: PasskeyProvider
    aaguid?: string
    attachment?: PasskeyAttachment
    transports?: string[]
    flags?: { up: boolean; uv: boolean; be: boolean; bs: boolean }
    reportedRk?: boolean
    prf?: PasskeyPrfShape
  }
  capabilities: PasskeyCapabilities
}

/** What a snapshot is built from. */
export type PasskeyDiagnosticsInput = {
  reference: string
  takenAt: number
  environment: { posture: DevicePosture; userAgent: UserAgentInfo; device?: TouchSnapshot }
  attempt?: { ceremony: PasskeyCeremonyKind; flow?: PasskeyFlow }
  call?: {
    kind: "create" | "assert"
    request: PasskeyCreateRequest | PasskeyAssertRequest
    evidence?: PasskeyAnswerEvidence
    route: PasskeyRoute
  }
  error?: unknown
  classification?: PasskeyClassification
  sameError: boolean
  capabilities: PasskeyCapabilities
}

const MESSAGE_MAX = 300
const USER_AGENT_MAX = 512
const TRANSPORTS_MAX = 8

/**
 * A name as the report route takes one: letters, digits and `:.+-_`, each run of anything else as
 * one `_`, at most 64 characters. Undefined for an empty one, so the snapshot drops that field
 * alone instead of the route dropping the snapshot.
 */
const labelOf = (name: string): string | undefined =>
  name.replace(/[^\w:.+-]+/g, "_").slice(0, 64) || undefined

/** A version as the report route takes one: up to four parts of up to six digits, else unknown. */
const versionOf = (version: string): string =>
  /^\d{1,6}(?:\.\d{1,6}){0,3}(?!\d)/.exec(version)?.[0] ?? "unknown"

const transportsOf = (transports: readonly string[]): string[] =>
  transports.flatMap((t) => labelOf(t) ?? []).slice(0, TRANSPORTS_MAX)
/** Whether a name is one a browser's WebAuthn exception carries; only those send their message. */
const browserError = (name: string): boolean =>
  name !== "other" &&
  name !== "TypeError" &&
  (PASSKEY_ERROR_NAMES as readonly string[]).includes(name)

function errorOf(error: unknown): PasskeyDiagnostics["outcome"]["error"] {
  if (typeof error !== "object" || error === null) return undefined
  const { name, message } = error as { name?: unknown; message?: unknown }
  const label = typeof name === "string" ? labelOf(name) : undefined
  if (!label) return undefined
  return {
    name: label,
    ...(browserError(name as string) && typeof message === "string"
      ? { message: message.slice(0, MESSAGE_MAX) }
      : {}),
  }
}

/** A refusal by its code and `data.kind` where it is a `WalletError`, else by its name and `kind`. */
function refusalOf(error: unknown): PasskeyDiagnostics["outcome"]["refusal"] {
  const { name, kind } =
    error instanceof WalletError
      ? { name: error.code, kind: error.data?.kind }
      : ((error ?? {}) as { name?: unknown; kind?: unknown })
  const label = typeof name === "string" ? labelOf(name) : undefined
  if (!label) return undefined
  const kindLabel = typeof kind === "string" ? labelOf(kind) : undefined
  return { class: label, ...(kindLabel ? { kind: kindLabel } : {}) }
}

function requestOf(
  call: NonNullable<PasskeyDiagnosticsInput["call"]>,
): PasskeyDiagnostics["request"] {
  const { request } = call
  const create = call.kind === "create" ? (request as PasskeyCreateRequest) : undefined
  const assert = call.kind === "assert" ? (request as PasskeyAssertRequest) : undefined
  return {
    kind: call.kind === "create" ? "create" : "get",
    route: call.route,
    ...(create?.authenticatorAttachment ? { attachment: create.authenticatorAttachment } : {}),
    ...(create ? { residentKey: create.residentKey ?? "required" } : {}),
    hints: [...(request.hints ?? [])],
    transports: transportsOf(assert?.transports ?? []),
    allowCredentials: assert?.credentialIds?.length ?? 0,
    prf: prfRequestedFor(request),
  }
}

function responseOf(evidence: PasskeyAnswerEvidence): PasskeyDiagnostics["response"] {
  const { flags, prf } = evidence
  return {
    provider: providerSlugFor(evidence.aaguid),
    ...(evidence.aaguid ? { aaguid: evidence.aaguid } : {}),
    ...(evidence.authenticatorAttachment ? { attachment: evidence.authenticatorAttachment } : {}),
    ...(evidence.transports ? { transports: transportsOf(evidence.transports) } : {}),
    ...(flags
      ? {
          flags: {
            up: flags.userPresent,
            uv: flags.userVerified,
            be: flags.backupEligible,
            bs: flags.backupState,
          },
        }
      : {}),
    ...(evidence.reportedRk === undefined ? {} : { reportedRk: evidence.reportedRk }),
    ...(prf ? { prf: { ...prf } } : {}),
  }
}

/** The snapshot of one ending, from values already read. */
export function passkeyDiagnosticsFor(input: PasskeyDiagnosticsInput): PasskeyDiagnostics {
  const { userAgent, posture } = input.environment
  const touch: TouchSnapshot = input.environment.device ?? { userAgent: "" }
  const { classification, call, error } = input
  const thrown = errorOf(error)
  const refusal = classification?.outcome === "refused" ? refusalOf(error) : undefined
  return {
    version: PASSKEY_DIAGNOSTICS_VERSION,
    reference: input.reference,
    takenAt: new Date(input.takenAt).toISOString(),
    device: {
      userAgent: touch.userAgent.slice(0, USER_AGENT_MAX),
      os: userAgent.osFamily,
      osVersion: versionOf(userAgent.osVersionReported),
      browser: userAgent.browserFamily,
      browserVersion: versionOf(userAgent.browserVersionReported),
      clientHints: !!(
        userAgent.platformFromHints ||
        userAgent.osVersionFromHints ||
        userAgent.browserFromHints
      ),
      ...(Number.isInteger(touch.maxTouchPoints) &&
      touch.maxTouchPoints! <= 255 &&
      touch.maxTouchPoints! >= 0
        ? { maxTouchPoints: touch.maxTouchPoints }
        : {}),
      posture,
      isIosDevice: isIosDevice(touch),
      iosBehindMacUserAgent: iosBehindMacUserAgent(touch),
    },
    ...(input.attempt ? { attempt: { ...input.attempt } } : {}),
    ...(call ? { request: requestOf(call) } : {}),
    outcome: {
      ...(classification ? { outcome: classification.outcome, reason: classification.reason } : {}),
      ...(thrown ? { error: thrown } : {}),
      ...(refusal ? { refusal } : {}),
      sameError: input.sameError,
    },
    ...(call?.evidence ? { response: responseOf(call.evidence) } : {}),
    capabilities: input.capabilities,
  }
}

const REFERENCE_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ"

/** Eight characters a person can read out, as `XXXX-XXXX`. */
export function passkeyReference(
  random: (bytes: Uint8Array) => Uint8Array = (bytes) => crypto.getRandomValues(bytes),
): string {
  const chars = Array.from(random(new Uint8Array(8)), (b) => REFERENCE_ALPHABET[b & 31])
  return `${chars.slice(0, 4).join("")}-${chars.slice(4).join("")}`
}

/** How long each capability read may take before the snapshot goes without it. */
export const CAPABILITY_WAIT_MS = 1_500

const CAPABILITY_KEY = /^[\w:.-]{1,64}$/
const CAPABILITY_MAX = 64

type CredentialStatics = {
  getClientCapabilities?: () => Promise<unknown>
  isUserVerifyingPlatformAuthenticatorAvailable?: () => Promise<unknown>
}

async function bounded<T>(
  read: (() => Promise<unknown>) | undefined,
  keep: (value: unknown) => T | undefined,
  wait: CeremonyClock["wait"],
  waitMs: number,
): Promise<PasskeyCapabilityRead<T>> {
  if (typeof read !== "function") return { state: "absent" }
  const answered = new AbortController()
  const timeout = wait(waitMs, answered.signal).then(
    (): PasskeyCapabilityRead<T> => ({ state: "timeout" }),
  )
  const answer = bestEffort("passkey.capabilitiesUnread", (async () => keep(await read()))()).then(
    (value): PasskeyCapabilityRead<T> =>
      value === undefined ? { state: "failed" } : { state: "read", value },
  )
  try {
    return await Promise.race([answer, timeout])
  } finally {
    answered.abort()
  }
}

function booleanEntries(value: unknown): Record<string, boolean> | undefined {
  if (typeof value !== "object" || value === null) return undefined
  const kept = Object.entries(value).filter(
    (entry): entry is [string, boolean] =>
      CAPABILITY_KEY.test(entry[0]) && typeof entry[1] === "boolean",
  )
  return Object.fromEntries(kept.slice(0, CAPABILITY_MAX))
}

/**
 * What the browser says it can do, each read bounded on `wait`, the caller's clock, so a call that
 * never answers leaves the snapshot without it instead of holding the sheet.
 */
export async function readPasskeyCapabilities(
  wait: CeremonyClock["wait"],
  waitMs: number = CAPABILITY_WAIT_MS,
): Promise<PasskeyCapabilities> {
  const statics = (
    typeof PublicKeyCredential === "undefined" ? {} : PublicKeyCredential
  ) as CredentialStatics
  const [clientCapabilities, platformAuthenticator] = await Promise.all([
    bounded(statics.getClientCapabilities?.bind(statics), booleanEntries, wait, waitMs),
    bounded(
      statics.isUserVerifyingPlatformAuthenticatorAvailable?.bind(statics),
      (value) => (typeof value === "boolean" ? value : undefined),
      wait,
      waitMs,
    ),
  ])
  return { clientCapabilities, platformAuthenticator }
}

function lines(value: unknown, path: string): string[] {
  if (Array.isArray(value)) return [`${path}: ${value.length ? value.join(", ") : "none"}`]
  if (typeof value === "object" && value !== null) {
    return Object.entries(value).flatMap(([key, inner]) =>
      lines(inner, path ? `${path}.${key}` : key),
    )
  }
  return [`${path}: ${String(value)}`]
}

/** The snapshot as text a person can paste: one `field: value` line per field, reference first. */
export function passkeyDiagnosticsText(diagnostics: PasskeyDiagnostics): string {
  const { reference, ...rest } = diagnostics
  return ["zk.money passkey report", `reference: ${reference}`, ...lines(rest, "")].join("\n")
}
