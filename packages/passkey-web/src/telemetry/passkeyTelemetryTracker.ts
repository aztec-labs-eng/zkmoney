/**
 * One `passkey_ceremony` event per passkey attempt. The ceremony's request hook reports every
 * native request, `wrap` ties each request to the call that made it, and attempt handles say what
 * the user was doing and how it ended. Nothing here throws into, waits on, or changes a ceremony.
 */

import { WalletError, bestEffort, bestEffortSync } from "@obsidion/core/errors"
import type {
  PasskeyAnswerEvidence,
  PasskeyAssertRequest,
  PasskeyAttachment,
  PasskeyCeremony,
  PasskeyCreateRequest,
  PasskeyRequestHook,
  PasskeyRequestSignal,
} from "../ceremony/passkeyCeremony.js"
import { type NativeLockCall, nativeLockFor } from "../ceremony/nativeLock.js"
import { passkeyExtensionFor } from "../ceremony/passkeyCeremony.js"
import { decodeUserHandleProvenance } from "../ceremony/userHandle.js"
import { type TouchSnapshot, currentDevicePosture } from "../browser/devicePosture.js"
import {
  type PhoneReach,
  currentPlatformAuthenticator,
  mislabelledAssertion,
  mislabelledCreation,
  safariMislabelsCrossDevice,
} from "../browser/passkeyCapabilities.js"
import { providerSlugFor } from "../rules/passkeyProviders.js"
import { madeOnFor } from "../rules/provenance.js"
import {
  type PasskeyClassification,
  type PasskeyEnvironmentProps,
  type PasskeyErrorPredicate,
  type PasskeyTelemetrySnapshot,
  attemptBucketFor,
  backupEligibleFor,
  checkedPasskeyClassification,
  classifyPasskeyError,
  elapsedBucketFor,
  passkeyDeviceDetailPropsFor,
  passkeyEnvironmentPropsFor,
  passkeyErrorNameFor,
  passkeyPrfPropsFor,
  type PasskeyDeviceDetailProps,
  type PasskeyPrfProps,
  passkeyRouteFor,
  phoneReachFor,
  promptsBucketFor,
  reportedRkFor,
} from "./passkeyTelemetry.js"
import {
  PASSKEY_CEREMONIES,
  PASSKEY_EXTENSIONS,
  PASSKEY_FLOWS,
  PASSKEY_NATIVE_LOCKS,
  PASSKEY_PLATFORM_AUTHENTICATORS,
  PASSKEY_PROVIDERS,
  type PasskeyAttempt,
  type PasskeyBackupEligible,
  type PasskeyCeremonyKind,
  type PasskeyCredentialCreated,
  type PasskeyElapsed,
  type PasskeyReportedRk,
  type PasskeyErrorName,
  type PasskeyExtension,
  type PasskeyFlow,
  type PasskeyMadeOn,
  type PasskeyNativeLock,
  type PasskeyOutcome,
  type PasskeyPhoneReach,
  type PasskeyPlatformAuthenticator,
  type PasskeyPrompts,
  type PasskeyProvider,
  type PasskeyReason,
  type PasskeyRoute,
  type PasskeySheetChoice,
} from "@obsidion/core/passkeyTelemetry"
import {
  currentUserAgentInfo,
  currentUserAgentInfoSync,
  parseUserAgent,
} from "../browser/userAgentInfo.js"
import {
  type PasskeyCapabilities,
  type PasskeyDiagnostics,
  type PasskeyDiagnosticsInput,
  passkeyDiagnosticsFor,
  passkeyReference,
} from "./passkeyDiagnostics.js"

/** The props of one `passkey_ceremony` event. */
export type PasskeyCeremonyProps = {
  ceremony: PasskeyCeremonyKind
  flow?: PasskeyFlow
  outcome: PasskeyOutcome
  reason?: PasskeyReason
  provider: PasskeyProvider
  credential_created?: PasskeyCredentialCreated
  /** On a row whose creation answered: the `credProps.rk` it reported. */
  reported_rk?: PasskeyReportedRk
  backup_eligible: PasskeyBackupEligible
  route: PasskeyRoute
  prompts: PasskeyPrompts
  attempt?: PasskeyAttempt
  elapsed?: PasskeyElapsed
  phone_reach?: PasskeyPhoneReach
  choice?: PasskeySheetChoice
  /** What the answering passkey's handle says about its creation; only on an assertion's row. */
  made_on?: PasskeyMadeOn
  /** On a failed row that ended on a thrown value: its name when listed, else `other`. */
  error_name?: PasskeyErrorName
  /** On a phone row once the probe has settled. */
  platform_authenticator?: PasskeyPlatformAuthenticator
  /** Which extension's script wraps the page's passkey creation, read as the row is sent. */
  extension?: PasskeyExtension
  /** What the page-start lock did to the browser's own `create` and `get`, read as the row is sent. */
  native_lock_create?: PasskeyNativeLock
  native_lock_get?: PasskeyNativeLock
} & PasskeyEnvironmentProps &
  PasskeyDeviceDetailProps &
  PasskeyPrfProps

/** `device` is the user-agent string and touch points the posture was read from, when known. */
export type PasskeyTelemetryEnvironment = Pick<
  PasskeyTelemetrySnapshot,
  "posture" | "userAgent"
> & {
  device?: TouchSnapshot
}

export type PasskeyAttemptContext = {
  ceremony: Exclude<PasskeyCeremonyKind, "untracked">
  flow?: PasskeyFlow
}

/** Reads a resolved value as the refusal or failure it stands for; `undefined` is a success. */
export type PasskeyResultClassifier<T> = (result: T) => PasskeyClassification | undefined

/**
 * Reads a ceremony as the running attempt's own: every request made through what it returns belongs
 * to that attempt, however long after the run started it is made — a chained assertion included.
 */
export type PasskeyRequestScope = (ceremony: PasskeyCeremony) => PasskeyCeremony

/** Hears the request signals of one run's own requests. */
export type PasskeyRequestListener = (signal: PasskeyRequestSignal) => void

/**
 * One user attempt. Every method is a no-op once the attempt has ended, except `run` and
 * `noteSheet`.
 */
export type PasskeyAttemptHandle = {
  /**
   * Runs `fn` as this attempt, which ends when it settles. Returns or throws what `fn` does. A run
   * that starts after the attempt ended is the next attempt of the same kind; one still in flight
   * when its attempt ends keeps its requests, and they send nothing. `onRequest` hears the signals
   * of the requests made through this run's scope, and of no others, however late they arrive.
   */
  run<T>(
    fn: (own: PasskeyRequestScope) => Promise<T>,
    classify?: PasskeyResultClassifier<T>,
    onRequest?: PasskeyRequestListener,
  ): Promise<T>
  /**
   * What a laptop's sheet decided: what its phone-route check answered, and the option it ran.
   * Every event this handle sends afterwards carries them, later runs included; an event already
   * sent is not changed.
   */
  noteSheet(sheet: { reach: PhoneReach; choice?: PasskeySheetChoice }): void
  /** Ends the attempt with an outcome no request produced. */
  end(outcome: PasskeyClassification): void
  /** The user cancelled in the app. */
  userCancelled(): void
  /** A newer attempt replaced this one. */
  superseded(): void
  /** The screen that owned this attempt went away. */
  unmounted(): void
}

export type PasskeyTelemetryOptions = {
  /** The front's transport. Called synchronously; whatever it throws or rejects is logged. */
  send: (props: PasskeyCeremonyProps) => void
  /** The front's own error tests, tried after the policy's. */
  extraPredicates?: readonly PasskeyErrorPredicate[]
  /** The front's clock, in ms, which times each request. */
  now: () => number
  /** The full environment, Client Hints included; read once, when the tracker is created. */
  environment?: () => Promise<PasskeyTelemetryEnvironment>
  /** What an event or snapshot uses until `environment` resolves. */
  syncEnvironment?: () => PasskeyTelemetryEnvironment
  /**
   * What a phone's platform-authenticator check answers. Started once, when the tracker is created
   * on a phone; nothing waits on it, so a row sent before it settles carries no answer.
   */
  platformAuthenticator?: () => Promise<PasskeyPlatformAuthenticator>
  /** Which extension's script wraps the page's creation; read once per row, as it is sent. */
  extension?: () => PasskeyExtension
  /** What the page-start lock recorded for a call; read once per row, as it is sent. */
  nativeLock?: (call: NativeLockCall) => PasskeyNativeLock | undefined
  /** The provider a snapshot names before any request of this page load. */
  fallbackProvider?: () => PasskeyProvider
  pageHideTarget?: EventTarget
  /**
   * What the browser says it can do; read once per diagnostic snapshot, when it is taken, usually
   * `readPasskeyCapabilities` on the front's clock.
   */
  capabilities: () => Promise<PasskeyCapabilities>
  /** A diagnostic snapshot's reference. */
  reference?: () => string
  /** Wall-clock time for a diagnostic snapshot, in ms since the epoch. */
  wallClock: () => number
}

export type PasskeyTelemetry = {
  /** Pass to `BrowserPasskeyCeremony`. */
  requestHook: PasskeyRequestHook
  /** Requests made through it belong to the newest attempt open when each one is made. */
  wrap(ceremony: PasskeyCeremony): PasskeyCeremony
  begin(context: PasskeyAttemptContext): PasskeyAttemptHandle
  /** `begin(context).run(fn, classify)`. */
  track<T>(
    context: PasskeyAttemptContext,
    fn: (own: PasskeyRequestScope) => Promise<T>,
    classify?: PasskeyResultClassifier<T>,
  ): Promise<T>
  /** The environment and the provider of the credential the latest request targeted. */
  snapshot(): PasskeyTelemetrySnapshot
  /**
   * The diagnostic snapshot for a refusal or failure a sheet shows: the one taken when an attempt
   * ended on `error` (or on an error it wraps as `cause`), else one taken on the first call for
   * `error`, naming its outcome beside the latest ended attempt's request with `sameError` false.
   * Synchronous, so a copy runs inside the tap that asked for it; the capabilities read started
   * when the snapshot was taken shows as `pending` until it answers. Each call for the same error
   * returns the same reference.
   */
  diagnostics(error?: unknown): PasskeyDiagnostics
  /**
   * What the phone's platform-authenticator check answered, as its rows send it: undefined on a
   * laptop and until the read settles.
   */
  platformAuthenticator(): PasskeyPlatformAuthenticator | undefined
}

type EndCause = "userCancelled" | "superseded" | "unmounted"

type Call = {
  kind: PasskeyRequestSignal["kind"]
  attempt: Attempt
  /** The request this call made, read for its shape: its salts and ids never leave the tracker. */
  request: PasskeyCreateRequest | PasskeyAssertRequest
  /** First `issued`; a re-issue keeps it. */
  issuedAt?: number
  settledAt?: number
  evidence?: PasskeyAnswerEvidence
  /** Creation only: the class the request asked for, which the mislabel gate reads. */
  requested?: PasskeyAttachment
  /** Assertion only: what the answering passkey's handle claims, read once the result is in. */
  madeOn?: PasskeyMadeOn
  /** The run whose scope made this request. */
  listener?: PasskeyRequestListener
}

type IssuedCall = Call & { issuedAt: number }

type Attempt = {
  ceremony: PasskeyCeremonyKind
  flow?: PasskeyFlow
  /** Begun by a caller, as opposed to a lone call outside any attempt. */
  tracked: boolean
  calls: Call[]
  firstAnswered?: Call
  /** This page load's count of attempts that issued a request, taken at its first. */
  number?: number
  cause?: EndCause
  /** A run is in flight; its settle ends the attempt. */
  running: boolean
  /** Its event is decided; requests its run still makes are silent. */
  closed: boolean
  phoneReach?: PasskeyPhoneReach
  choice?: PasskeySheetChoice
}

type Ending =
  | { kind: "succeeded" }
  | {
      kind: "failed"
      classification: () => PasskeyClassification | undefined
      /** Set when a thrown value ended the attempt. */
      errorName?: PasskeyErrorName
      /** The thrown value that ended the attempt. */
      error?: unknown
    }
  | { kind: "pagehide" }

const SUCCEEDED: Ending = { kind: "succeeded" }
/** Ended with no outcome of its own: only a recorded cause can speak for it. */
const STOPPED: Ending = { kind: "failed", classification: () => undefined }

const UNKNOWN_ENVIRONMENT: PasskeyTelemetryEnvironment = {
  posture: "laptop",
  userAgent: parseUserAgent({ userAgent: "" }),
}

const listed = <T extends string>(values: readonly T[], value: unknown): value is T =>
  (values as readonly unknown[]).includes(value)

/** Tracker work never reaches a ceremony: a throw is logged and yields nothing. */
function quiet<T>(action: () => T): T | undefined {
  return bestEffortSync("unknown", action, undefined)
}

const currentTouch = (): TouchSnapshot | undefined =>
  typeof navigator === "undefined"
    ? undefined
    : { userAgent: navigator.userAgent ?? "", maxTouchPoints: navigator.maxTouchPoints }

const defaultEnvironment = async (): Promise<PasskeyTelemetryEnvironment> => ({
  posture: currentDevicePosture(),
  userAgent: await currentUserAgentInfo(),
  device: currentTouch(),
})

const defaultSyncEnvironment = (): PasskeyTelemetryEnvironment => ({
  posture: currentDevicePosture(),
  userAgent: currentUserAgentInfoSync(),
  device: currentTouch(),
})

/** One taken snapshot: its values when taken, and the capabilities once their read answers. */
type Capture = {
  input: Omit<PasskeyDiagnosticsInput, "capabilities">
  capabilities?: PasskeyCapabilities
}

const UNREAD_CAPABILITIES: PasskeyCapabilities = {
  clientCapabilities: { state: "failed" },
  platformAuthenticator: { state: "failed" },
}

const PENDING_CAPABILITIES: PasskeyCapabilities = {
  clientCapabilities: { state: "pending" },
  platformAuthenticator: { state: "pending" },
}

/** How many `cause` links a sheet's error may wrap the ended attempt's error in. */
const CAUSE_DEPTH = 5

const defaultPageHideTarget = (): EventTarget | undefined => {
  const target = globalThis as Partial<EventTarget>
  return typeof target.addEventListener === "function" &&
    typeof target.removeEventListener === "function"
    ? (target as EventTarget)
    : undefined
}

export function createPasskeyTelemetry(options: PasskeyTelemetryOptions): PasskeyTelemetry {
  const { now } = options
  const syncEnvironment = options.syncEnvironment ?? defaultSyncEnvironment
  const pageHideTarget = options.pageHideTarget ?? defaultPageHideTarget()

  let environment: PasskeyTelemetryEnvironment | undefined
  void bestEffort(
    "unknown",
    (async () => {
      environment = (await (options.environment ?? defaultEnvironment)()) ?? environment
    })(),
  )

  const calls = new WeakMap<object, Call>()
  /** Begun attempts that are open or still running, oldest first; a new call joins the last. */
  const open: Attempt[] = []
  /** Every attempt not yet closed, lone calls included. */
  const live = new Set<Attempt>()
  const promptFreeSent = new Set<string>()
  let attemptsIssued = 0
  let issuedAny = false
  let latestAaguid: string | undefined
  /** Held in memory only: credential ids never leave the tracker. */
  const credentialAaguids = new Map<string, string | undefined>()

  const currentEnvironment = () => environment ?? quiet(syncEnvironment) ?? UNKNOWN_ENVIRONMENT

  let platformAuthenticator: PasskeyPlatformAuthenticator | undefined
  if (quiet(syncEnvironment)?.posture === "phone") {
    void bestEffort(
      "unknown",
      (async () => {
        const value = await (options.platformAuthenticator ?? currentPlatformAuthenticator)()
        if (listed(PASSKEY_PLATFORM_AUTHENTICATORS, value)) platformAuthenticator = value
      })(),
    )
  }

  const onPageHide = () => {
    for (const attempt of [...live]) quiet(() => finish(attempt, { kind: "pagehide" }))
  }

  function openAttempt(context: Pick<Attempt, "ceremony" | "flow">, tracked: boolean): Attempt {
    const attempt: Attempt = { ...context, tracked, calls: [], running: false, closed: false }
    if (tracked) open.push(attempt)
    live.add(attempt)
    if (live.size === 1) quiet(() => pageHideTarget?.addEventListener("pagehide", onPageHide))
    return attempt
  }

  function close(attempt: Attempt): void {
    attempt.closed = true
    if (!attempt.running) release(attempt)
    live.delete(attempt)
    if (live.size === 0) quiet(() => pageHideTarget?.removeEventListener("pagehide", onPageHide))
  }

  /** New calls stop joining the attempt. */
  function release(attempt: Attempt): void {
    const index = open.indexOf(attempt)
    if (index >= 0) open.splice(index, 1)
  }

  const issuedCalls = (attempt: Attempt): IssuedCall[] =>
    attempt.calls.filter((c): c is IssuedCall => c.issuedAt !== undefined)

  const failure = (attempt: Attempt, error: unknown): Ending => ({
    kind: "failed",
    classification: () =>
      classifyPasskeyError(error, {
        issued: issuedCalls(attempt).length > 0,
        answered: attempt.firstAnswered !== undefined,
        extraPredicates: options.extraPredicates,
      }),
    errorName: passkeyErrorNameFor(error),
    error,
  })

  /** Snapshots by the error that ended their attempt. */
  const captures = new WeakMap<object, Capture>()
  /** The latest attempt that ended without succeeding, for a sheet whose error none matches. */
  let lastEnded: Attempt | undefined

  /** Starts the capability read a snapshot reports once it answers. */
  function taking(input: Capture["input"]): Capture {
    const taken: Capture = { input }
    void bestEffort("passkey.capabilitiesUnread", (async () => options.capabilities())()).then(
      (read) => void (taken.capabilities = read ?? UNREAD_CAPABILITIES),
    )
    return taken
  }

  /** The call a snapshot describes: the attempt's latest issued request, else its latest call. */
  function describedCall(attempt: Attempt | undefined): PasskeyDiagnosticsInput["call"] {
    if (!attempt) return undefined
    const issued = issuedCalls(attempt)
    const call =
      issued.reduce<IssuedCall | undefined>(
        (latest, c) => (latest && latest.issuedAt > c.issuedAt ? latest : c),
        undefined,
      ) ?? attempt.calls.at(-1)
    if (!call) return undefined
    const env = currentEnvironment()
    return {
      kind: call.kind,
      request: call.request,
      ...(call.evidence ? { evidence: call.evidence } : {}),
      route: call.evidence ? passkeyRouteFor(call.kind, routeEvidence(call, env)) : "unknown",
    }
  }

  function diagnosticsInput(
    attempt: Attempt | undefined,
    error: unknown,
    classification: PasskeyClassification | undefined,
    sameError: boolean,
  ): Omit<PasskeyDiagnosticsInput, "capabilities"> {
    const call = describedCall(attempt)
    return {
      reference: (options.reference ?? passkeyReference)(),
      takenAt: options.wallClock(),
      environment: currentEnvironment(),
      ...(attempt
        ? {
            attempt: {
              ceremony: attempt.ceremony,
              ...(attempt.flow ? { flow: attempt.flow } : {}),
            },
          }
        : {}),
      ...(call ? { call } : {}),
      ...(error === undefined ? {} : { error }),
      ...(classification ? { classification } : {}),
      sameError,
    }
  }

  /** Takes the snapshot of an attempt that ended without succeeding. */
  function capture(
    attempt: Attempt,
    error: unknown,
    classification: PasskeyClassification | undefined,
  ): void {
    lastEnded = attempt
    const taken = taking(diagnosticsInput(attempt, error, classification, true))
    if (typeof error === "object" && error !== null) captures.set(error, taken)
  }

  function captureFor(error: unknown): Capture | undefined {
    let link = error
    for (let depth = 0; depth <= CAUSE_DEPTH; depth++) {
      if (typeof link !== "object" || link === null) return undefined
      const found = captures.get(link)
      if (found) return found
      link = (link as { cause?: unknown }).cause
    }
    return undefined
  }

  /**
   * A snapshot for an error no ended attempt matches, kept under it so its reference holds. A
   * sheet's card is read as the coded error it holds as its `cause`.
   */
  function takeUnmatched(error: unknown): Capture {
    const subject =
      typeof error === "object" &&
      error !== null &&
      !(error instanceof Error) &&
      (error as { cause?: unknown }).cause instanceof WalletError
        ? (error as { cause: WalletError }).cause
        : error
    const classification =
      subject === undefined
        ? undefined
        : quiet(() =>
            classifyPasskeyError(subject, {
              issued: false,
              answered: false,
              extraPredicates: options.extraPredicates,
            }),
          )
    const taken = taking(diagnosticsInput(lastEnded, subject, classification, false))
    if (typeof error === "object" && error !== null) captures.set(error, taken)
    return taken
  }

  function diagnostics(error?: unknown): PasskeyDiagnostics {
    const taken = quiet(() => captureFor(error)) ?? takeUnmatched(error)
    return passkeyDiagnosticsFor({
      ...taken.input,
      capabilities: taken.capabilities ?? PENDING_CAPABILITIES,
    })
  }

  /** Closes the attempt and sends what its ending means, if anything. */
  function finish(attempt: Attempt, ending: Ending): void {
    if (attempt.closed) return
    close(attempt)
    if (ending.kind === "succeeded") {
      if (issuedCalls(attempt).length > 0) emit(attempt, "succeeded")
      return
    }
    if (attempt.cause === "userCancelled") return emit(attempt, "cancelled", "in_app_cancel")
    if (attempt.cause) return
    if (ending.kind === "pagehide") return emit(attempt, "abandoned")
    const classification = checkedPasskeyClassification(ending.classification())
    quiet(() => capture(attempt, ending.error, classification))
    if (classification) {
      emit(attempt, classification.outcome, classification.reason, ending.errorName)
    }
  }

  /**
   * The answer's class as the device it came from, not as the browser labelled it. Inside the
   * window Safari calls another device's answer this laptop's own, and a route that reads the
   * label verbatim counts a phone or a security key as same-device. The drivers read the same
   * answer through the same two gates before the policy sees it.
   */
  function routeEvidence(call: Call, env: PasskeyTelemetryEnvironment): PasskeyAnswerEvidence {
    const evidence = call.evidence ?? {}
    const misreportsCrossDevice = quiet(() => safariMislabelsCrossDevice(env.userAgent))
    const mislabelled =
      call.kind === "create"
        ? mislabelledCreation({
            reported: evidence,
            requested: call.requested,
            misreportsCrossDevice,
          })
        : mislabelledAssertion({
            reportedAttachment: evidence.authenticatorAttachment,
            posture: env.posture,
            misreportsCrossDevice,
          })
    return mislabelled ? { ...evidence, authenticatorAttachment: "cross-platform" } : evidence
  }

  function emit(
    attempt: Attempt,
    outcome: PasskeyOutcome,
    reason?: PasskeyReason,
    errorName?: PasskeyErrorName,
  ): void {
    const issued = issuedCalls(attempt)
    if (issued.length === 0) {
      const key = `${attempt.ceremony}:${attempt.flow ?? ""}:${outcome}:${reason ?? ""}`
      if (promptFreeSent.has(key)) return
      promptFreeSent.add(key)
    }
    const creates = attempt.calls.filter((call) => call.kind === "create")
    const created = creates.find((call) => call.evidence)
    const createIssued = creates.some((call) => call.issuedAt !== undefined)
    const answered = attempt.firstAnswered
    const last = issued.reduce<IssuedCall | undefined>(
      (latest, call) => (latest && latest.issuedAt > call.issuedAt ? latest : call),
      undefined,
    )
    const env = currentEnvironment()
    const extension = quiet(() => (options.extension ?? passkeyExtensionFor)())
    const nativeLock = options.nativeLock ?? nativeLockFor
    const lockCreate = quiet(() => nativeLock("create"))
    const lockGet = quiet(() => nativeLock("get"))
    const props: PasskeyCeremonyProps = {
      ceremony: attempt.ceremony,
      ...(attempt.flow ? { flow: attempt.flow } : {}),
      outcome,
      ...(reason ? { reason } : {}),
      provider: created ? providerSlugFor(created.evidence?.aaguid) : "unknown",
      ...(created ? { reported_rk: reportedRkFor(created.evidence) } : {}),
      ...(created
        ? { credential_created: "yes" as const }
        : createIssued
        ? { credential_created: "no" as const }
        : {}),
      backup_eligible: backupEligibleFor(answered?.evidence),
      route: answered ? passkeyRouteFor(answered.kind, routeEvidence(answered, env)) : "unknown",
      prompts: promptsBucketFor(issued.length),
      ...(attempt.number === undefined ? {} : { attempt: attemptBucketFor(attempt.number) }),
      ...(last ? { elapsed: elapsedBucketFor((last.settledAt ?? now()) - last.issuedAt) } : {}),
      ...(attempt.phoneReach ? { phone_reach: attempt.phoneReach } : {}),
      ...(attempt.choice ? { choice: attempt.choice } : {}),
      // A creation's row says what answered it; only an assertion's row says what its passkey claims.
      ...(attempt.ceremony !== "create" && answered?.kind === "assert" && answered.madeOn
        ? { made_on: answered.madeOn }
        : {}),
      ...(errorName && outcome === "failed" ? { error_name: errorName } : {}),
      ...(platformAuthenticator && env.posture === "phone"
        ? { platform_authenticator: platformAuthenticator }
        : {}),
      ...(listed(PASSKEY_EXTENSIONS, extension) ? { extension } : {}),
      ...(listed(PASSKEY_NATIVE_LOCKS, lockCreate) ? { native_lock_create: lockCreate } : {}),
      ...(listed(PASSKEY_NATIVE_LOCKS, lockGet) ? { native_lock_get: lockGet } : {}),
      ...passkeyEnvironmentPropsFor(env),
      ...passkeyDeviceDetailPropsFor(env),
      ...(answered ? passkeyPrfPropsFor(answered.request, answered.evidence) : {}),
    }
    void bestEffort("unknown", (async () => options.send(props))())
  }

  /** An assertion naming exactly one credential this tracker knows; anything else is unknown. */
  function targetedAaguid(signal: PasskeyRequestSignal): string | undefined {
    const ids = signal.kind === "assert" ? signal.request.credentialIds : undefined
    return ids?.length === 1 ? credentialAaguids.get(ids[0]!) : undefined
  }

  function hear(signal: PasskeyRequestSignal): void {
    const call = calls.get(signal.request)
    const listener = call?.listener
    if (listener) quiet(() => listener(signal))
    if (signal.phase === "issued") {
      issuedAny = true
      latestAaguid = targetedAaguid(signal)
      if (!call || call.issuedAt !== undefined) return
      call.issuedAt = now()
      if (!call.attempt.closed) call.attempt.number ??= ++attemptsIssued
      return
    }
    if (signal.kind === "create") latestAaguid = signal.evidence?.aaguid
    if (!call || call.evidence) return
    call.evidence = signal.evidence ?? {}
    if (signal.kind === "create") call.requested = signal.request.authenticatorAttachment
    call.attempt.firstAnswered ??= call
  }

  function startCall(
    kind: Call["kind"],
    request: PasskeyCreateRequest | PasskeyAssertRequest,
    owner?: Attempt,
    listener?: PasskeyRequestListener,
  ): Call {
    // A call with no scope joins whichever attempt is newest when it is made, which is all a call
    // made outside a run can be read as. A run's own requests take its scope and stay its.
    const attempt = owner ?? open.at(-1) ?? openAttempt({ ceremony: "untracked" }, false)
    const call: Call = { kind, attempt, request, listener }
    attempt.calls.push(call)
    calls.set(request, call)
    return call
  }

  function settleCall(call: Call, settled: { result: unknown } | { error: unknown }): void {
    call.settledAt = now()
    if ("result" in settled && call.kind === "create" && call.evidence) {
      const id = (settled.result as { credentialId?: unknown } | undefined)?.credentialId
      if (typeof id === "string") credentialAaguids.set(id, call.evidence.aaguid)
    }
    // The handle names the account, so only the enum it decodes to is kept.
    if ("result" in settled && call.kind === "assert") {
      const handle = (settled.result as { userHandle?: unknown } | undefined)?.userHandle
      if (handle instanceof Uint8Array) call.madeOn = madeOnFor(decodeUserHandleProvenance(handle))
    }
    if (call.attempt.tracked) return
    finish(call.attempt, "result" in settled ? SUCCEEDED : failure(call.attempt, settled.error))
  }

  async function watched<R extends PasskeyCreateRequest | PasskeyAssertRequest, T>(
    kind: Call["kind"],
    request: R,
    owner: Attempt | undefined,
    invoke: (request: R) => Promise<T>,
    listener?: PasskeyRequestListener,
  ): Promise<T> {
    const copy = { ...request }
    const call = quiet(() => startCall(kind, copy, owner, listener))
    let result: T
    try {
      result = await invoke(copy)
    } catch (error) {
      if (call) quiet(() => settleCall(call, { error }))
      throw error
    }
    if (call) quiet(() => settleCall(call, { result }))
    return result
  }

  /** The browser behind a ceremony this tracker wrapped, so a scope can ask the same one. */
  const browsers = new WeakMap<PasskeyCeremony, PasskeyCeremony>()

  function wrapping(
    inner: PasskeyCeremony,
    owner?: Attempt,
    listener?: PasskeyRequestListener,
  ): PasskeyCeremony {
    const ceremony: PasskeyCeremony = {
      create: (request) =>
        watched("create", request, owner, (copy) => inner.create(copy), listener),
      assert: (request) =>
        watched("assert", request, owner, (copy) => inner.assert(copy), listener),
    }
    quiet(() => browsers.set(ceremony, inner))
    return ceremony
  }

  const scopeFor =
    (owner: Attempt, listener?: PasskeyRequestListener): PasskeyRequestScope =>
    (ceremony) =>
      quiet(() => wrapping(browsers.get(ceremony) ?? ceremony, owner, listener)) ?? ceremony

  function begin(context: PasskeyAttemptContext): PasskeyAttemptHandle {
    const of: Pick<Attempt, "ceremony" | "flow"> = {
      ceremony: listed(PASSKEY_CEREMONIES, context.ceremony) ? context.ceremony : "untracked",
      flow: listed(PASSKEY_FLOWS, context.flow) ? context.flow : undefined,
    }
    /** What the handle speaks for; a run started after it ended speaks for the next one. */
    let attempt = quiet(() => openAttempt(of, true))
    let sheet: Pick<Attempt, "phoneReach" | "choice"> = {}
    const ended = () => !attempt || attempt.closed

    // The first cause stays. Replacing or unmounting an attempt with no run ends it there.
    const mark = (cause: EndCause) =>
      quiet(() => {
        if (ended()) return
        attempt!.cause ??= cause
        if (cause !== "userCancelled" && !attempt!.running) finish(attempt!, STOPPED)
      })

    return {
      async run<T>(
        fn: (own: PasskeyRequestScope) => Promise<T>,
        classify?: PasskeyResultClassifier<T>,
        onRequest?: PasskeyRequestListener,
      ): Promise<T> {
        if (ended()) {
          attempt = quiet(() => openAttempt(of, true))
          if (attempt) Object.assign(attempt, sheet)
        }
        const owner = attempt
        if (!owner) return fn((ceremony) => ceremony)
        owner.running = true
        let result: T
        try {
          result = await fn(scopeFor(owner, onRequest))
        } catch (error) {
          quiet(() => finish(owner, failure(owner, error)))
          throw error
        } finally {
          owner.running = false
          if (owner.closed) release(owner)
        }
        quiet(() => {
          const classification = checkedPasskeyClassification(quiet(() => classify?.(result)))
          finish(
            owner,
            classification ? { kind: "failed", classification: () => classification } : SUCCEEDED,
          )
        })
        return result
      },
      noteSheet: ({ reach, choice }) =>
        quiet(() => {
          sheet = { phoneReach: phoneReachFor(reach), choice }
          if (!ended()) Object.assign(attempt!, sheet)
        }),
      end: (outcome) =>
        quiet(() => {
          if (!ended()) finish(attempt!, { kind: "failed", classification: () => outcome })
        }),
      userCancelled: () => mark("userCancelled"),
      superseded: () => mark("superseded"),
      unmounted: () => mark("unmounted"),
    }
  }

  return {
    requestHook: (signal) => void quiet(() => hear(signal)),
    wrap: (inner) => wrapping(inner),
    begin,
    track: (context, fn, classify) => begin(context).run(fn, classify),
    snapshot() {
      const { posture, userAgent } = currentEnvironment()
      if (issuedAny) {
        return {
          posture,
          userAgent,
          provider: providerSlugFor(latestAaguid),
          ...(latestAaguid ? { aaguid: latestAaguid } : {}),
        }
      }
      const fallback = quiet(() => options.fallbackProvider?.())
      return {
        posture,
        userAgent,
        provider: listed(PASSKEY_PROVIDERS, fallback) ? fallback : "unknown",
      }
    },
    diagnostics,
    platformAuthenticator: () => platformAuthenticator,
  }
}
