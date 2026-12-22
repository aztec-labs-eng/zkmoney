import { WalletError, bestEffort, bestEffortSync, diagnosticText } from "@obsidion/core/errors"
import type { BackupKeyCreation } from "@obsidion/core/types"
import { markPasskeyWritten, relatedOrigin } from "../refusals/passkeyErrors.js"
import type { PasskeyExtension } from "@obsidion/core/passkeyTelemetry"
import { type UserHandleProvenance, encodeUserHandle } from "./userHandle.js"
import { isRpDomainSuffix } from "../rules/relyingParty.js"
import { currentUserAgentInfoSync, iosBelowFloor } from "../browser/userAgentInfo.js"
import { authDataFromAttestation, p256FromAuthData, p256FromSpki } from "./attestation.js"
import {
  type AuthenticatorDataFlags,
  parseAaguid,
  parseAttestedAaguid,
  parseAuthenticatorDataFlags,
} from "./authenticatorData.js"
import { base64UrlToBytes } from "./bytes.js"
import {
  type KeptPasskeyApi,
  keptPasskeyApiFor,
  nativeLockFor,
  printsNative,
} from "./nativeLock.js"

export const passkeysSupported = () =>
  typeof window !== "undefined" &&
  typeof window.PublicKeyCredential !== "undefined" &&
  typeof (navigator as Navigator & { locks?: LockManager }).locks?.request === "function"

export type PasskeyAttachment = "platform" | "cross-platform"

export type PasskeyHint = "hybrid" | "client-device" | "security-key"

export type PasskeyResidentKey = "required" | "preferred"

export type PasskeyCreateRequest = {
  rpId: string
  rpName: string
  userName: string
  authenticatorAttachment?: PasskeyAttachment
  hints?: readonly PasskeyHint[]
  residentKey?: PasskeyResidentKey
  extensionAllowed?: boolean
  prfFirstSalt: Uint8Array
  prfSecondSalt?: Uint8Array
  provenance?: UserHandleProvenance
  timeoutMs?: number
  signal?: AbortSignal
  onWritten?: (credentialId: string) => void
}

export type PasskeyCreateResult = BackupKeyCreation["created"] & {
  prfFirst?: Uint8Array
  prfSecond?: Uint8Array
  authenticatorAttachment?: PasskeyAttachment
  userVerified?: boolean
  attestedAaguid?: string
  discoverable?: boolean
}

export type PasskeyAssertRequest = {
  rpId: string
  challenge: Uint8Array
  credentialIds?: string[]
  transports?: readonly string[]
  hints?: readonly PasskeyHint[]
  prfFirstSalt?: Uint8Array
  prfSecondSalt?: Uint8Array
  signal?: AbortSignal
}

export type PasskeyAssertResult = {
  credentialId: string
  prfFirst?: Uint8Array
  prfSecond?: Uint8Array
  authenticatorAttachment?: PasskeyAttachment
  backupEligible?: boolean
  userVerified?: boolean
  signatureDer: Uint8Array
  authenticatorData: Uint8Array
  clientDataJSON: Uint8Array
  userHandle?: Uint8Array
}

export interface PasskeyCeremony {
  create(request: PasskeyCreateRequest): Promise<PasskeyCreateResult>
  assert(request: PasskeyAssertRequest): Promise<PasskeyAssertResult>
}

export type PasskeyPrfShape = {
  enabled?: boolean
  first?: number
  second?: number
}

export type PasskeyAnswerEvidence = {
  authenticatorAttachment?: PasskeyAttachment
  backupEligible?: boolean
  flags?: Omit<AuthenticatorDataFlags, "attestedCredentialData">
  prf?: PasskeyPrfShape
  aaguid?: string
  transports?: readonly string[]
  reportedRk?: boolean
}

export type PasskeyRequestSignal =
  | { phase: "issued"; kind: "create"; request: PasskeyCreateRequest }
  | { phase: "issued"; kind: "assert"; request: PasskeyAssertRequest }
  | {
      phase: "answered"
      kind: "create"
      request: PasskeyCreateRequest
      evidence: PasskeyAnswerEvidence
    }
  | {
      phase: "answered"
      kind: "assert"
      request: PasskeyAssertRequest
      evidence: PasskeyAnswerEvidence
    }

export type PasskeyRequestHook = (signal: PasskeyRequestSignal) => void

type TabSlot = {
  turn: Promise<void>
  active?: { controller: AbortController }
}

const TAB_SLOT_KEY = "__zkMoneyWebAuthnTabSlot"
const globalScope = globalThis as typeof globalThis & { [TAB_SLOT_KEY]?: TabSlot }

function tabSlot(): TabSlot {
  return (globalScope[TAB_SLOT_KEY] ??= { turn: Promise.resolve() })
}

export type TabPasskeyRequest = { kept: boolean }

export type TabRequestSink = (request: TabPasskeyRequest | undefined) => void

type CredentialCall = "get" | "create"

function credentialSource(call: CredentialCall): string | undefined {
  try {
    return Function.prototype.toString.call(navigator.credentials[call])
  } catch {
    return undefined
  }
}

function scripted(call: CredentialCall, source: string): boolean {
  return !printsNative(call, source)
}

function ownOverride(call: CredentialCall): boolean {
  try {
    const container = navigator.credentials
    const own = Object.getOwnPropertyDescriptor(container, call)
    if (!own || !("value" in own)) return false
    let proto = Object.getPrototypeOf(container)
    while (proto) {
      const inherited = Object.getOwnPropertyDescriptor(proto, call)
      if (inherited) {
        if ("value" in inherited && inherited.value === own.value) return false
        const lock = nativeLockFor(call)
        return !(
          (lock === "applied" || lock === "restored") &&
          own.writable === false &&
          own.configurable === false &&
          printsNative(call, Function.prototype.toString.call(own.value))
        )
      }
      proto = Object.getPrototypeOf(proto)
    }
    return false
  } catch {
    return false
  }
}

const BITWARDEN_MARKER = /\bfallbackRequested\b/
const ONEPASSWORD_MARKER = /\bhints\b/

export function passkeyExtensionFor(): PasskeyExtension {
  const source = credentialSource("create")
  if (source === undefined) return "none"
  if (!scripted("create", source) && !ownOverride("create")) return "none"
  if (BITWARDEN_MARKER.test(source)) return "bitwarden"
  if (ONEPASSWORD_MARKER.test(source)) return "1password"
  return "other"
}

export function extensionAnswersPasskeys(call: CredentialCall = "get"): boolean {
  const source = credentialSource(call)
  return source !== undefined && (scripted(call, source) || ownOverride(call))
}

function announce(sink: TabRequestSink | undefined, request: TabPasskeyRequest | undefined): void {
  if (sink) bestEffortSync("unknown", () => sink(request), undefined)
}

const PENDING_REQUEST_RE = /request is already pending/i

const EVICTED = Symbol.for("zkMoney.passkeyEvicted")
const BITWARDEN_RP_REFUSAL_MESSAGE = "'rp.id' cannot be used with the current origin"
const BITWARDEN_NOT_ALLOWED_MESSAGE = "The operation either timed out or was not allowed."

function describeError(error: unknown): { name?: string; text?: string } {
  try {
    const { name } = (error ?? {}) as { name?: unknown }
    return { name: typeof name === "string" ? name : undefined, text: diagnosticText(error) }
  } catch {
    return {}
  }
}

export const isWedgedTabError = (error: unknown): boolean =>
  error instanceof WalletError && error.code === "passkey.tabWedged"

export const isEvictedRequestError = (error: unknown): boolean =>
  typeof error === "object" && error !== null && Object.hasOwn(error, EVICTED)

export const isNoCredentialError = (error: unknown): boolean =>
  error instanceof WalletError && error.code === "passkey.noCredential"

export const isUnsupportedAlgorithmError = (error: unknown): boolean =>
  error instanceof WalletError && error.code === "passkey.unsupportedAlgorithm"

function isRpRefusal(error: unknown): boolean {
  const { name, text } = describeError(error)
  return name === "SecurityError" || text === BITWARDEN_RP_REFUSAL_MESSAGE
}

export type CeremonyTiming = {
  handoffWaitMs: number
  teardownWaitMs: number
  focusWaitMs: number
  pendingRetryDelaysMs: readonly number[]
  requestTimeoutMs: number
}

export const DEFAULT_CEREMONY_TIMING: CeremonyTiming = {
  handoffWaitMs: 90_000,
  teardownWaitMs: 1_500,
  focusWaitMs: 10_000,
  pendingRetryDelaysMs: [200, 500, 1_000, 2_000, 3_000, 3_000],
  requestTimeoutMs: 60_000,
}

export type CeremonyClock = {
  now: () => number
  wait: (ms: number, signal: AbortSignal) => Promise<boolean>
}

function untilAborted(signal: AbortSignal): { aborted: Promise<never>; detach: () => void } {
  let onAbort = () => {}
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason)
    if (signal.aborted) onAbort()
    else signal.addEventListener("abort", onAbort, { once: true })
  })
  return { aborted, detach: () => signal.removeEventListener("abort", onAbort) }
}

async function awaitWithDeadline(
  settled: Promise<void>,
  ms: number,
  onDeadline: () => void,
  graceMs: number,
  signal: AbortSignal,
  wait: CeremonyClock["wait"],
): Promise<void> {
  const done = new AbortController()
  const reached = wait(ms, done.signal).then(() => "deadline" as const)
  const { aborted, detach } = untilAborted(signal)
  try {
    const winner = await Promise.race([settled.then(() => "settled" as const), reached, aborted])
    if (winner === "settled") return
    onDeadline()
    await Promise.race([settled, wait(graceMs, done.signal), aborted])
  } finally {
    done.abort()
    detach()
  }
}

async function awaitDocumentReady(
  waitMs: number,
  signal: AbortSignal,
  wait: CeremonyClock["wait"],
): Promise<void> {
  if (typeof document === "undefined" || typeof window === "undefined") return
  const ready = () => document.visibilityState !== "hidden" && document.hasFocus()
  if (ready()) return
  const capped = new AbortController()
  await new Promise<void>((resolve, reject) => {
    function stop() {
      capped.abort()
      document.removeEventListener("visibilitychange", done)
      window.removeEventListener("focus", done)
      signal.removeEventListener("abort", abort)
    }
    function done() {
      if (!ready()) return
      stop()
      resolve()
    }
    function abort() {
      stop()
      reject(signal.reason)
    }
    void wait(waitMs, capped.signal).then((passed) => {
      if (!passed) return
      stop()
      resolve()
    })
    document.addEventListener("visibilitychange", done)
    window.addEventListener("focus", done)
    signal.addEventListener("abort", abort, { once: true })
  })
}

async function issueWithRetries<T>(
  request: (signal: AbortSignal) => Promise<T>,
  signal: AbortSignal,
  delaysMs: readonly number[],
  wait: CeremonyClock["wait"],
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await request(signal)
    } catch (err) {
      if (!PENDING_REQUEST_RE.test(diagnosticText(err))) throw err
      if (attempt >= delaysMs.length)
        throw new WalletError("passkey.tabWedged", undefined, { cause: err })
      await wait(delaysMs[attempt]!, signal)
      signal.throwIfAborted()
    }
  }
}

async function withTabSlot<T>(
  request: (signal: AbortSignal) => Promise<T>,
  timing: CeremonyTiming,
  wait: CeremonyClock["wait"],
  signal: AbortSignal | undefined,
  kept: boolean,
  sink: TabRequestSink | undefined,
): Promise<T> {
  signal?.throwIfAborted()
  const slot = tabSlot()
  const turn = slot.turn
  let release!: () => void
  slot.turn = new Promise<void>((resolve) => (release = resolve))

  const controller = new AbortController()
  const forward = () => controller.abort(signal!.reason)
  signal?.addEventListener("abort", forward, { once: true })
  let held = false
  try {
    await awaitWithDeadline(
      turn,
      timing.handoffWaitMs,
      () =>
        slot.active?.controller.abort(
          Object.defineProperty(
            new DOMException("evicted a wedged passkey request", "AbortError"),
            EVICTED,
            { value: true },
          ),
        ),
      timing.teardownWaitMs,
      controller.signal,
      wait,
    )
    await awaitDocumentReady(timing.focusWaitMs, controller.signal, wait)
    slot.active = { controller }
    held = true
    announce(sink, { kept })
    return await issueWithRetries(request, controller.signal, timing.pendingRetryDelaysMs, wait)
  } finally {
    signal?.removeEventListener("abort", forward)
    if (held) {
      if (slot.active?.controller === controller) {
        slot.active = undefined
        announce(sink, undefined)
      }
      release()
    } else {
      void turn.then(release)
    }
  }
}

export function decodePrfSlot(results: unknown, slot: "first" | "second"): Uint8Array | undefined {
  const bytes = bytesOf((results as Record<string, unknown> | undefined)?.[slot])
  return bytes?.length === 32 ? bytes : undefined
}

const isByte = (b: unknown): boolean =>
  Number.isInteger(b) && (b as number) >= 0 && (b as number) <= 255

function bytesOf(value: unknown): Uint8Array | undefined {
  if (value instanceof Uint8Array) return value
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
  }
  if (Object.prototype.toString.call(value) === "[object ArrayBuffer]") {
    return new Uint8Array(value as ArrayBuffer)
  }
  if (Array.isArray(value) && Array.from(value).every(isByte)) return Uint8Array.from(value)
  return undefined
}

function toAttachment(value: string | null | undefined): PasskeyAttachment | undefined {
  return value === "platform" || value === "cross-platform" ? value : undefined
}

function readFlags(authenticatorData: Uint8Array | undefined): AuthenticatorDataFlags | undefined {
  if (!authenticatorData) return undefined
  try {
    return parseAuthenticatorDataFlags(authenticatorData)
  } catch {
    return undefined
  }
}

function readTransports(response: AuthenticatorAttestationResponse): readonly string[] | undefined {
  if (typeof response.getTransports !== "function") return undefined
  try {
    return response.getTransports()
  } catch {
    return undefined
  }
}

export function readAaguid(authenticatorData: Uint8Array | undefined): string | undefined {
  if (!authenticatorData) return undefined
  try {
    return parseAaguid(authenticatorData)
  } catch {
    return undefined
  }
}

function prfInputs(first?: Uint8Array, second?: Uint8Array) {
  if (!first && !second) return undefined
  return {
    prf: {
      eval: {
        ...(first ? { first: first as BufferSource } : {}),
        ...(second ? { second: second as BufferSource } : {}),
      },
    },
  } as AuthenticationExtensionsClientInputs
}

type CreationOptionsL3 = PublicKeyCredentialCreationOptions & { hints?: readonly PasskeyHint[] }
type RequestOptionsL3 = PublicKeyCredentialRequestOptions & { hints?: readonly PasskeyHint[] }

function readSpki(response: AuthenticatorAttestationResponse): Uint8Array | undefined {
  if (typeof response.getPublicKey !== "function") return undefined
  try {
    const spki = response.getPublicKey()
    return spki ? new Uint8Array(spki) : undefined
  } catch {
    return undefined
  }
}

function readAlgorithm(response: AuthenticatorAttestationResponse): unknown {
  if (typeof response.getPublicKeyAlgorithm !== "function") return "unreported"
  try {
    return response.getPublicKeyAlgorithm()
  } catch {
    return "unreported"
  }
}

function tryRead<T>(read: () => T): T | undefined {
  try {
    return read()
  } catch {
    return undefined
  }
}

function answerFacts(
  credential: PublicKeyCredential,
  authData: Uint8Array | undefined,
): Pick<PasskeyAnswerEvidence, "backupEligible" | "flags" | "prf"> {
  const parsed = tryRead(() => parseAuthenticatorDataFlags(authData!))
  const flags = parsed && {
    userPresent: parsed.userPresent,
    userVerified: parsed.userVerified,
    backupEligible: parsed.backupEligible,
    backupState: parsed.backupState,
  }
  const prf = tryRead(() => prfShape(credential.getClientExtensionResults()))
  return {
    backupEligible: flags?.backupEligible,
    ...(flags ? { flags } : {}),
    ...(prf ? { prf } : {}),
  }
}

function prfShape(extensions: unknown): PasskeyPrfShape {
  const prf = (extensions as { prf?: { enabled?: unknown; results?: unknown } } | null)?.prf
  const results = prf?.results as Record<string, unknown> | undefined
  const first = bytesOf(results?.first)?.length
  const second = bytesOf(results?.second)?.length
  return {
    ...(typeof prf?.enabled === "boolean" ? { enabled: prf.enabled } : {}),
    ...(first === undefined ? {} : { first }),
    ...(second === undefined ? {} : { second }),
  }
}

function creationEvidence(credential: PublicKeyCredential): PasskeyAnswerEvidence {
  const response = tryRead(() => credential.response as AuthenticatorAttestationResponse)
  const authData =
    tryRead(() => new Uint8Array(response!.getAuthenticatorData())) ??
    tryRead(() => authDataFromAttestation(new Uint8Array(response!.attestationObject)))
  const transports = tryRead(() => readTransports(response!))
  const rk = tryRead(
    () =>
      (credential.getClientExtensionResults() as { credProps?: { rk?: unknown } }).credProps?.rk,
  )
  return {
    authenticatorAttachment: tryRead(() => toAttachment(credential.authenticatorAttachment)),
    ...answerFacts(credential, authData),
    aaguid: tryRead(() => parseAttestedAaguid(authData!)),
    transports: Array.isArray(transports)
      ? transports.filter((t): t is string => typeof t === "string")
      : undefined,
    ...(typeof rk === "boolean" ? { reportedRk: rk } : {}),
  }
}

function assertionEvidence(credential: PublicKeyCredential): PasskeyAnswerEvidence {
  const response = tryRead(() => credential.response as AuthenticatorAssertionResponse)
  return {
    authenticatorAttachment: tryRead(() => toAttachment(credential.authenticatorAttachment)),
    ...answerFacts(
      credential,
      tryRead(() => new Uint8Array(response!.authenticatorData)),
    ),
  }
}

function notify(hook: PasskeyRequestHook | undefined, signal: () => PasskeyRequestSignal): void {
  if (!hook) return
  void bestEffort("unknown", (async () => hook(signal()))())
}

const HELD_MS = Symbol("requestHeldMs")

export function recordRequestHeld(error: unknown, heldMs: number): void {
  if (typeof error === "object" && error !== null)
    Reflect.defineProperty(error, HELD_MS, { value: heldMs, configurable: true })
}

export function requestHeldMs(error: unknown): number | undefined {
  return typeof error === "object" && error !== null
    ? (Reflect.getOwnPropertyDescriptor(error, HELD_MS)?.value as number | undefined)
    : undefined
}

export const BLOCKED_PROMPT_MS = 1_000

export function isBlockedPromptError(error: unknown): boolean {
  if (describeError(error).name !== "NotAllowedError") return false
  const held = requestHeldMs(error) ?? requestHeldMs((error as { cause?: unknown }).cause)
  return held !== undefined && held < BLOCKED_PROMPT_MS
}

async function withRpError<T>(
  rpId: string,
  request: () => Promise<T>,
  now: () => number,
): Promise<T> {
  const issuedAt = now()
  try {
    return await request()
  } catch (error) {
    const thrown = rpErrorFor(rpId, error)
    recordRequestHeld(thrown, now() - issuedAt)
    throw thrown
  }
}

function rpErrorFor(rpId: string, error: unknown): unknown {
  if (
    isRpRefusal(error) &&
    typeof location !== "undefined" &&
    !isRpDomainSuffix(location.hostname, rpId)
  ) {
    return relatedOrigin(error, {
      iosBelowFloor: iosBelowFloor(currentUserAgentInfoSync()),
      bitwarden: describeError(error).text === BITWARDEN_RP_REFUSAL_MESSAGE,
    })
  }
  const { name, text } = describeError(error)
  if (name === "Error" && text === BITWARDEN_NOT_ALLOWED_MESSAGE) {
    return new DOMException(BITWARDEN_NOT_ALLOWED_MESSAGE, "NotAllowedError")
  }
  return error
}

const applyFunction = Reflect.apply

async function issueCredentialCall(
  call: CredentialCall,
  kept: KeptPasskeyApi | undefined,
  options: { signal: AbortSignal; publicKey: CreationOptionsL3 | RequestOptionsL3 },
): Promise<Credential | null> {
  try {
    if (kept) {
      return (await applyFunction(kept, navigator.credentials, [options])) as Credential | null
    }
    return call === "create"
      ? await navigator.credentials.create(options as CredentialCreationOptions)
      : await navigator.credentials.get(options as CredentialRequestOptions)
  } catch (error) {
    throw options.signal.aborted ? options.signal.reason : error
  }
}

export class BrowserPasskeyCeremony implements PasskeyCeremony {
  constructor(
    private readonly clock: CeremonyClock,
    private readonly timing: CeremonyTiming = DEFAULT_CEREMONY_TIMING,
    private readonly onRequest?: PasskeyRequestHook,
    private readonly onTabRequest?: TabRequestSink,
  ) {}

  async create(request: PasskeyCreateRequest): Promise<PasskeyCreateResult> {
    const kept = request.extensionAllowed ? keptPasskeyApiFor("create") : undefined
    const userHandle = encodeUserHandle(request.userName, request.provenance)
    const residentKey = request.residentKey ?? "required"
    const publicKey: CreationOptionsL3 = {
      rp: { id: request.rpId, name: request.rpName },
      user: {
        id: userHandle,
        name: request.userName,
        displayName: request.userName,
      },
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      pubKeyCredParams: [{ type: "public-key", alg: -7 }],
      authenticatorSelection: {
        residentKey,
        requireResidentKey: residentKey === "required",
        userVerification: "required",
        ...(request.authenticatorAttachment
          ? { authenticatorAttachment: request.authenticatorAttachment }
          : {}),
      },
      ...(request.hints ? { hints: request.hints } : {}),
      attestation: "none",
      timeout: request.timeoutMs ?? this.timing.requestTimeoutMs,
      extensions: { ...prfInputs(request.prfFirstSalt, request.prfSecondSalt), credProps: true },
    }
    const credential = (await withTabSlot(
      (signal) => {
        notify(this.onRequest, () => ({ phase: "issued", kind: "create", request }))
        return withRpError(
          request.rpId,
          () => issueCredentialCall("create", kept, { signal, publicKey }),
          this.clock.now,
        )
      },
      this.timing,
      this.clock.wait,
      request.signal,
      kept !== undefined,
      this.onTabRequest,
    )) as PublicKeyCredential | null
    if (!credential)
      throw new WalletError("passkey.noCredential", "Passkey creation returned no credential")
    try {
      request.onWritten?.(credential.id)
      notify(this.onRequest, () => ({
        phase: "answered",
        kind: "create",
        request,
        evidence: creationEvidence(credential),
      }))

      const response = credential.response as AuthenticatorAttestationResponse
      const attestation = new Uint8Array(response.attestationObject)
      const authData =
        typeof response.getAuthenticatorData === "function"
          ? new Uint8Array(response.getAuthenticatorData())
          : authDataFromAttestation(attestation)
      const spki = readSpki(response)
      const pubkey =
        (spki && p256FromSpki(spki)) ?? (authData && p256FromAuthData(authData)) ?? undefined
      if (!pubkey) {
        const alg = readAlgorithm(response)
        const provider = readAaguid(authData) ?? "unknown provider"
        throw new WalletError(
          "passkey.unsupportedAlgorithm",
          `Passkey was created with algorithm ${String(alg)} by ${provider}, ` +
            "not ES256; the account contract requires P-256",
        )
      }

      const extensions = credential.getClientExtensionResults() as {
        prf?: { results?: unknown }
        credProps?: { rk?: unknown }
      }
      const flags = readFlags(authData)
      const rk = extensions.credProps?.rk
      return {
        credentialId: credential.id,
        pubkey,
        prfFirst: decodePrfSlot(extensions.prf?.results, "first"),
        prfSecond: decodePrfSlot(extensions.prf?.results, "second"),
        authenticatorAttachment: toAttachment(credential.authenticatorAttachment),
        backupEligible: flags?.backupEligible,
        userVerified: flags?.userVerified,
        aaguid: readAaguid(authData),
        attestedAaguid: authData ? tryRead(() => parseAttestedAaguid(authData)) : undefined,
        transports: readTransports(response),
        discoverable: typeof rk === "boolean" ? rk : undefined,
        userHandle,
      }
    } catch (err) {
      throw markPasskeyWritten(err)
    }
  }

  async assert(request: PasskeyAssertRequest): Promise<PasskeyAssertResult> {
    const kept =
      !request.hints || request.hints.includes("client-device")
        ? keptPasskeyApiFor("get")
        : undefined
    const publicKey: RequestOptionsL3 = {
      rpId: request.rpId,
      challenge: request.challenge as BufferSource,
      userVerification: "required",
      allowCredentials: request.credentialIds?.map((id) => ({
        id: base64UrlToBytes(id) as BufferSource,
        type: "public-key" as const,
        ...(request.transports?.length
          ? { transports: request.transports as AuthenticatorTransport[] }
          : {}),
      })),
      ...(request.hints ? { hints: request.hints } : {}),
      ...(kept ? { timeout: this.timing.requestTimeoutMs } : {}),
      extensions: prfInputs(request.prfFirstSalt, request.prfSecondSalt),
    }
    const credential = (await withTabSlot(
      (signal) => {
        notify(this.onRequest, () => ({ phase: "issued", kind: "assert", request }))
        return withRpError(
          request.rpId,
          () => issueCredentialCall("get", kept, { signal, publicKey }),
          this.clock.now,
        )
      },
      this.timing,
      this.clock.wait,
      request.signal,
      kept !== undefined,
      this.onTabRequest,
    )) as PublicKeyCredential | null
    if (!credential)
      throw new WalletError("passkey.noCredential", "Passkey assertion returned no credential")
    notify(this.onRequest, () => ({
      phase: "answered",
      kind: "assert",
      request,
      evidence: assertionEvidence(credential),
    }))

    const response = credential.response as AuthenticatorAssertionResponse
    const extensions = credential.getClientExtensionResults() as {
      prf?: { results?: unknown }
    }
    const authenticatorData = new Uint8Array(response.authenticatorData)
    const flags = readFlags(authenticatorData)
    return {
      credentialId: credential.id,
      prfFirst: decodePrfSlot(extensions.prf?.results, "first"),
      prfSecond: decodePrfSlot(extensions.prf?.results, "second"),
      authenticatorAttachment: toAttachment(credential.authenticatorAttachment),
      backupEligible: flags?.backupEligible,
      userVerified: flags?.userVerified,
      signatureDer: new Uint8Array(response.signature),
      authenticatorData,
      clientDataJSON: new Uint8Array(response.clientDataJSON),
      ...(response.userHandle ? { userHandle: new Uint8Array(response.userHandle) } : {}),
    }
  }
}
