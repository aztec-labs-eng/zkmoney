import { WalletError, bestEffort, diagnosticText } from "@obsidion/core/errors"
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
} from "@obsidion/core/passkeyTelemetry"

export const PASSKEY_DIAGNOSTICS_VERSION = 1

export type PasskeyCapabilityRead<T> =
  | { state: "read"; value: T }
  | { state: "absent" | "timeout" | "failed" | "pending" }

export type PasskeyCapabilities = {
  clientCapabilities: PasskeyCapabilityRead<Record<string, boolean>>
  platformAuthenticator: PasskeyCapabilityRead<boolean>
}

export type PasskeyDiagnostics = {
  version: typeof PASSKEY_DIAGNOSTICS_VERSION
  reference: string
  takenAt: string
  device: {
    userAgent: string
    os: OsFamily
    osVersion: string
    browser: BrowserFamily
    browserVersion: string
    clientHints: boolean
    maxTouchPoints?: number
    posture: DevicePosture
    isIosDevice: boolean
    iosBehindMacUserAgent: boolean
  }
  attempt?: { ceremony: PasskeyCeremonyKind; flow?: PasskeyFlow }
  request?: {
    kind: "create" | "get"
    route: PasskeyRoute
    attachment?: PasskeyAttachment
    residentKey?: PasskeyResidentKey
    hints: PasskeyHint[]
    transports: string[]
    allowCredentials: number
    prf: PasskeyPrfRequested
  }
  outcome: {
    outcome?: PasskeyOutcome
    reason?: PasskeyReason
    error?: { name: string; message?: string }
    refusal?: { class: string; kind?: string }
    sameError: boolean
  }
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

const labelOf = (name: string): string | undefined =>
  name.replace(/[^\w:.+-]+/g, "_").slice(0, 64) || undefined

const versionOf = (version: string): string =>
  /^\d{1,6}(?:\.\d{1,6}){0,3}(?!\d)/.exec(version)?.[0] ?? "unknown"

const transportsOf = (transports: readonly string[]): string[] =>
  transports.flatMap((t) => labelOf(t) ?? []).slice(0, TRANSPORTS_MAX)
const browserError = (name: string): boolean =>
  name !== "other" &&
  name !== "TypeError" &&
  (PASSKEY_ERROR_NAMES as readonly string[]).includes(name)

function errorOf(error: unknown): PasskeyDiagnostics["outcome"]["error"] {
  if (typeof error !== "object" || error === null) return undefined
  const { name } = error as { name?: unknown }
  const label = typeof name === "string" ? labelOf(name) : undefined
  if (!label) return undefined
  return {
    name: label,
    ...(browserError(name as string) && { message: diagnosticText(error).slice(0, MESSAGE_MAX) }),
  }
}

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

export function passkeyReference(
  random: (bytes: Uint8Array) => Uint8Array = (bytes) => crypto.getRandomValues(bytes),
): string {
  const chars = Array.from(random(new Uint8Array(8)), (b) => REFERENCE_ALPHABET[b & 31])
  return `${chars.slice(0, 4).join("")}-${chars.slice(4).join("")}`
}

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

export function passkeyDiagnosticsText(diagnostics: PasskeyDiagnostics): string {
  const { reference, ...rest } = diagnostics
  return ["zk.money passkey report", `reference: ${reference}`, ...lines(rest, "")].join("\n")
}
