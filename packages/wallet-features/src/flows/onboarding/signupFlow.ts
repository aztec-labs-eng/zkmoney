/** The signup screen's flow: its state, its commands, and the record exits it reacts to. */
import type { Hex } from "viem"
import {
  beginTicketSignupAccount,
  type Claims,
  boundToTicketSignup,
  broadcastJob,
  broadcastSettled,
  cacheConfirmedNameClaim,
  chainOf,
  type ChosenTag,
  clearClaimStash,
  clockPasses,
  clearTicketSignup,
  closeRegistration,
  collectOnboardingKeys,
  completeTicketSignupAccount,
  currentRegistration as latestOpenRegistration,
  drawTag,
  isTicketSignup,
  isTicketSignupCreating,
  latestRegistration,
  loadedRegistrations,
  loadRegistrationTerms,
  loadTicketSignupAccount,
  loadTicketSignupAttempt,
  type MadePasskey,
  makePasskey,
  memoryStore,
  type Navigate,
  normalizeTag,
  type OnboardingKeys,
  type PasskeyAttempt,
  type PasskeyAttemptContext,
  type PastUserClaimRequest,
  offerClaimLink,
  peekClaimStash,
  type PlatformErrors,
  peekTicketSignup,
  type PendingRegistrationRecord,
  type ReadonlyStore,
  RECEIVE_TO_ACCOUNT,
  type RegistrationRoute,
  restartTicketSignupAccount,
  routeGrantIsCurrent,
  saveMadeAccount,
  saveTicketSignupAccount,
  selectPendingExit,
  type Session,
  type SignupAuth,
  type SignupStash,
  type Store,
  tagField,
  type Task,
  type TelemetryProps,
  type TicketDeviceKeys,
  TxInFlightError,
  valueOf,
  WalletError,
  type WalletPlatform,
  within,
  STAGE_NOTHING,
  lapTimer,
} from "@obsidion/front-core/headless"
import { retrySignDeps } from "../registration/retrySignDeps"
import { actionFailed, failureCode } from "../../failureCode"
import { bestEffort, bestEffortSync, isPasskeyRefusal } from "@obsidion/core/errors"
import { Network } from "@obsidion/core/constants"
import type { NameClaimResponse } from "@obsidion/core/types"
import { BackupCredentialIdLengthError, type ObsidionAccount } from "@obsidion/sdk"
import { afterGate, type SpeedDecision } from "../../paylink/registrationSpeed"
import {
  expectsEarned,
  hasCustody,
  hasDepositAdmission,
  type AdmissionRules,
} from "../../registration/admission"
import { pastUserPickFree } from "../../registration/pastUser"
import { wireTermsFundTicket, type AskRules } from "../../registration/registrationAsk"
import copy from "../../onboarding/OnboardingScreen/OnboardingScreen.copy"
import { isGateCancelled, type CeremonyGate } from "../identity/ceremonyGate"
import { reusePasskeyAccount, type SignInDeps } from "../identity/passkeyAccount"
import { signOut, type SignOutPage } from "../identity/signOut"
import { storedInvite } from "../invite/inboundInvite"
import { markNewAccountHere } from "../migration/upgradeLock"
import { linkIdentity } from "../paylink/linkIdentity"
import { openStashedLink } from "../paylink/linkStatus"
import {
  claimSponsoredLink,
  type PaylinkPage,
  type PaylinkSession,
  type PendingDepositsDevice,
  viewLink,
  type SponsoredPaylinkDeps,
} from "../paylink/sponsoredPaylink"
import { linkDeposit, type LinkDeposit } from "../../paylink/linkDeposit"
import { VOUCHER_ANSWER_MS } from "../../paylink/linkVoucher"
import {
  commitTicketSpeed as commitSpeed,
  dropTicketWaiver,
  ticketActivation,
  ticketSignupRegistration,
  ticketSignupRoute,
} from "../paylink/ticketContinuation"
import { rememberReissuedClaim } from "../registration/receivedClaims"
import { abandonPendingRegistration } from "../registration/abandonRegistration"
import { labelSessionPasskey } from "../registration/chooseOwnName"
import { runDetectionTick, type DetectionDeps } from "../registration/registrationDetection"
import { selectDepositEntry, type OwedRegistration } from "../registration/owedRegistration"
import {
  claimTag,
  type PasskeySignInScope,
  type SignInPage,
  type SignInSession,
} from "./oxideOnboarding"
import { stashAfterActivation } from "./afterActivation"
import { nameClaimPending } from "../registration/openRegistration"
import { getClaimStatus, isNameTaken, isRegistrationStage, type ClaimTagOutcome } from "./tagClaim"
import { prewarmGoldenTicket } from "./goldenTicket"
import { classifyCreateFailure, type CreateAttempt, type CreateTypes } from "./createFailure"
import {
  signupTransition,
  type InviteNote,
  type SignupEvent,
  type SignupPasskey,
  type SignupState,
  type Step,
} from "./signupTransition"
import type { BackupAddChoice } from "../identity/backupPasskeyTerms"

/** Failures passkey_ceremony reports, which onboarding_failed leaves to it. */
const PASSKEY_STEP_CODE = /^passkey_/
const CREATE_PASSKEY: PasskeyAttemptContext = { ceremony: "create", flow: "onboarding" }
const REUSE_PASSKEY: PasskeyAttemptContext = { ceremony: "sign_in", flow: "onboarding" }
/** How long an earned-price replacement waits on the old address's broadcast. */
const REPLACE_SETTLE_MS = 60_000

/** What the flow calls out to over `platform`; tests stand in for any of them. */
export const signupIo = (platform: Pick<WalletPlatform, "passkey" | "telemetry" | "errors">) => ({
  telemetry: () => platform.passkey.passkeyTelemetry,
  fire: (name: string, props?: TelemetryProps) => platform.telemetry.event(name, props),
  fireOnboarding: (name: string, props?: TelemetryProps) =>
    platform.telemetry.onboardingEvent(name, props),
  landing: (page: string) => platform.telemetry.landing(page),
  report: (error: unknown, context: string, options?: Parameters<PlatformErrors["report"]>[2]) =>
    platform.errors.report(error, context, options),
  makePasskey,
  saveMadeAccount,
  claimTag,
  getClaimStatus,
  drawTag,
  grantIsCurrent: routeGrantIsCurrent,
  reuse: reusePasskeyAccount,
  viewLink,
  claimLink: claimSponsoredLink,
  ticketActivation,
})

export type SignupIo = ReturnType<typeof signupIo>

/** A proof the tab verified before any passkey: the old wallet's, and the tag its grant went to. */
type VerifiedPastUser = PastUserClaimRequest & {
  account: Hex
  tag?: string
  spent?: boolean
  /** The fragment of the paylink the check handed out. */
  fragment?: string
}

/** The page a signup runs on: a sign-in's and a link's, the sign-out it can end in, and the taps the pre-boot screen took. */
export type SignupPage = SignInPage &
  PaylinkPage &
  SignOutPage & {
    preBoot: {
      readonly taps: ReadonlyStore<{ create: boolean }>
      takeCreate(): boolean
      takePasskey(): boolean
      takeOwnTag(): { tag?: string } | undefined
    }
    /** Home's deposit sheet is asked for: the page's overlay holds a loader until it mounts. */
    depositSheet: Store<boolean>
  }

/**
 * What a signup reads of its session beyond a sign-in's and a sponsored link's:
 * the device's keys, an auth that also takes the creation sheet's snapshot, the tab's signup, its
 * past user and the link claims running, and the registration's identity task.
 */
interface SignupParts {
  page: SignupPage
  device: ReadonlyStore<
    TicketDeviceKeys &
      PendingDepositsDevice &
      Record<"passkeyMap" | "credentialId" | "storageId" | "msk", string | null>
  >
  auth: SignupAuth
  signup: SignupStash
  pastUser: {
    state: ReadonlyStore<{ verified?: VerifiedPastUser }>
    setVerified(verified: VerifiedPastUser | undefined): void
    /** The verified proof was spent before its grant. */
    claimedAtGrant(): void
  }
  claims: Claims
  tasks: Session["tasks"] & { registrationIdentity: Task }
  /** The open registration while it owes its deposit: one that needs no check opens Home's sheet. */
  owedRegistration: ReadonlyStore<OwedRegistration | null>
}

/** The session a signup runs in: its parts first, so a read of the device sees every key it reads. */
export type SignupSession = SignupParts & SignInSession & PaylinkSession

/** The sign-up's backup passkey, which the front creates over its own passkey ceremony. */
export interface SignupBackupFront {
  /** What this device recorded of the session's passkey when it was created. */
  passkeyOf(session: SignupSession): SignupPasskey
  /**
   * Creates the backup passkey and moves the one-key account to the two-key set before its claim,
   * so the registration installs both passkeys.
   */
  add(input: {
    session: SignupSession
    keys: OnboardingKeys
    tag: string
    choice?: BackupAddChoice
    /** The add's try in this signup, from 1. */
    attempt: number
    /** The payment link a ticket signup is bound to. */
    ticketId?: string
    signal: AbortSignal
  }): Promise<{ account: ObsidionAccount; session: SignupSession; passkey: SignupPasskey }>
  /**
   * Picks a backup passkey the account already has, seals the master key to it again and moves the
   * one-key account to the set it completes, the sign-up passkey first, as `add` does.
   */
  useExisting(input: {
    session: SignupSession
    keys: OnboardingKeys
    tag: string
    /** The backup's try in this signup, from 1, shared with `add`; its report carries it. */
    attempt: number
    signal: AbortSignal
  }): Promise<{ account: ObsidionAccount; session: SignupSession; passkey: SignupPasskey }>
  /** A passkey this page made that no account names yet, as its creation recorded it. */
  madePasskeyOf(session: SignupSession, made: MadePasskey): SignupPasskey
  /**
   * Creates the backup of a held passkey and seals its master key to it. Nothing is saved: the
   * backup's `save` moves the account once the held passkey's account is saved.
   */
  make(input: {
    session: SignupSession
    made: MadePasskey
    tag: string
    choice?: BackupAddChoice
    attempt: number
    signal: AbortSignal
  }): Promise<MadeSignupBackup>
}

/** A backup passkey made and sealed for a held passkey's master key, which no record names yet. */
export interface MadeSignupBackup {
  credentialId: string
  passkey: SignupPasskey
  /** Moves the saved one-key account to the two-key address this backup completes. */
  save(input: {
    session: SignupSession
    keys: OnboardingKeys
    tag: string
    ticketId?: string
  }): Promise<{ account: ObsidionAccount; session: SignupSession }>
}

/**
 * What the front hands the signup that no platform member answers: the build's asks, a sign-in
 * over a session, the registration's detection deps, a past user's grant, the in-app browser's
 * hold and the status a creation reports its passkey attempt through.
 */
export interface SignupFront {
  askRules: AskRules
  admissionRules: AdmissionRules
  signIn(session: SignupSession): SignInDeps<SignupSession, PasskeySignInScope>
  detectionDeps(
    session: SignupSession,
    extras?: Pick<DetectionDeps, "getSignDeps">,
  ): Promise<DetectionDeps>
  /** The grant a past user's verified proof earns for `tag`. */
  grantPastUser(verified: PastUserClaimRequest, tag: string): Promise<string>
  /** The error says the past user's proof was already spent. */
  pastUserUsed(error: unknown): boolean
  /** An in-app browser's up-front notice holds the signup on this device. */
  inAppHold(): boolean
  /** The status a creation reports through, scoped to the passkey attempt `own`. */
  attemptStatus(own: unknown): (status: string) => void
  /** Set where the build offers a backup passkey at sign-up. */
  signupBackup?: SignupBackupFront
  /** Asks the passkey managers to delete a passkey this page made for an account it gave up. */
  discardPasskey(credentialId: string): void
}

/** A dev build's `?mock=` preview, which fakes every backend step (`dev/mockOnboarding.ts`). */
export interface OnboardingMock<P extends CreateTypes = CreateTypes> {
  step: "invite" | "terms" | "create" | "claim" | "pending" | "ready" | "backup" | "accountReady"
  /** The passkeys, the backup picker's state, the refusal card and the work the preview opens on. */
  state?: Partial<
    Pick<
      SignupState<P>,
      | "busyPhase"
      | "rootPasskey"
      | "backupPasskey"
      | "backupRefused"
      | "backupRefusal"
      | "backupBusy"
      | "modalRefusal"
    >
  >
  /** The laptop sheet over the passkey step: what the browser said, or this browser's own answer. */
  sheet?: { reach?: P["reach"]; creation?: P["creation"]; reopened?: P["reopen"] }
  busy: boolean
  handle: string
  /** Set only for the funded preview: a synthetic record, never the chain's. */
  depositPhase?: "funded"
  /** The schedule the previews quote, and a deposit already at the address, in base units. */
  min: bigint
  fee: bigint
  received?: bigint
  tokenSymbol: string
}

export interface SignupDeps<P extends CreateTypes = CreateTypes> {
  /** The session the screen opened under. */
  session: SignupSession
  front: SignupFront
  io?: Partial<SignupIo>
  /** The page's preview, in a dev build that asked for one. */
  mock?: OnboardingMock<P> | null
}

/** The screen's latest render: what the flow reads when it acts, not when it opened. */
export interface SignupInputs<P extends CreateTypes = CreateTypes> {
  navigate: Navigate
  gate: { gate: CeremonyGate<P>; cancel(): void; dismiss(): void }
  /** The ticket signup's hold and speed, from the paylink's hooks. */
  ticketHeld: boolean
  ticketSpeed?: { decision?: SpeedDecision; settle(): SpeedDecision | undefined }
  embedded: boolean
  draftTag?: string
  ticketSignup: boolean
  /** A sponsored link's deps short of its signing account. */
  paylinkKit?: Omit<SponsoredPaylinkDeps, "account">
  /** The tag `/claim/:handle` names, folded. */
  routeHandle?: string
  pathname: string
  params: URLSearchParams
  /** The owner `/enter` checked a bound grant for. */
  boundGrantOwner?: string
  next?: string
}

/** Dev preview only: a claim and record the deposit panel renders, never written anywhere. */
function previewOf(
  mock: OnboardingMock | null,
  l1ChainId: number,
  nowMs: number,
): {
  claim: NameClaimResponse | undefined
  record: PendingRegistrationRecord | null
} {
  if (!mock?.depositPhase) return { claim: undefined, record: null }
  const now = Math.floor(nowMs / 1000)
  return {
    claim: {
      signature: "0x00",
      nonce: "1",
      deadline: String(now + 3600),
      hold: { deadline: String(now + 7 * 86_400) },
      terms: {
        fee: String(mock.fee),
        minDeposit: String(mock.min),
        nonce: "1",
        deadline: "9999999999",
        signature: "0x00",
        reduced: false,
        ticket: false,
      },
    },
    record: {
      account: `0x${"0".repeat(38)}f1`,
      tag: mock.handle,
      nameHash: `0x${"11".repeat(32)}` as Hex,
      l2Address: `0x${"22".repeat(32)}` as Hex,
      l1ChainId,
      sipaAddress: `0x${"0".repeat(38)}c3`,
      fee: "0",
      depositToken: `0x${"0".repeat(38)}d4`,
      broadcast: true,
      phase: mock.depositPhase,
      retries: 0,
      startTime: nowMs,
      fundedAt: nowMs,
    } satisfies PendingRegistrationRecord,
  }
}

export function openSignupFlow<P extends CreateTypes>(
  deps: SignupDeps<P>,
  latest: () => SignupInputs<P>,
) {
  const { platform } = deps.session.page
  const { front } = deps
  const io = { ...signupIo(platform), ...deps.io }
  // What the signup is decides at open; the rest is read as it acts.
  const inputs = latest()
  const { draftTag, routeHandle, params } = inputs
  const { config } = deps.session.page
  const { signup, pastUser, claims } = deps.session
  /** The session commands run under: the screen's, then whatever each hand-off returns. */
  let session = deps.session

  const fromPaylink =
    inputs.ticketSignup && Boolean(peekTicketSignup(platform.storage.tabStash)) && !routeHandle
  const ticketFragment = fromPaylink
    ? peekTicketSignup(platform.storage.tabStash)?.fragment
    : undefined
  /** A paylink signup's route, off its marker as the claim reads it: a refusal can reprice it. */
  const ticketRoute = () => ticketSignupRoute(peekTicketSignup(platform.storage.tabStash))
  const readTicketAttempt = () =>
    ticketFragment
      ? loadTicketSignupAttempt(session, config.rpId, linkIdentity(ticketFragment))
      : null
  const ticketAttempt = (() => {
    try {
      return readTicketAttempt()
    } catch {
      return null
    }
  })()
  const resumedTicket = ticketAttempt !== null && !isTicketSignupCreating(ticketAttempt)
  const resuming = params.get("resume") === "1"
  /** A sign-in found this signup's account with no account record: it restarts after its passkey. */
  const restarted = resuming && params.get("restart") === "1"
  const recoveryVisit = params.get("recovery") === "1"
  const entryCohort = routeHandle ? "link" : "direct"
  const mock = deps.mock ?? null
  const preview = previewOf(mock, config.l1ChainId, deps.session.page.now())
  const openRecord = ticketFragment
    ? ticketSignupRegistration(
        session,
        ticketFragment,
        resumedTicket ? ticketAttempt.l2Address : undefined,
      )
    : latestOpenRegistration(loadedRegistrations(session.registrations))
  const hasRouteGrant = () => {
    const tag = latest().routeHandle
    return Boolean(tag && signup.grantToken(tag))
  }
  // A visitor with nothing here yet: no account, no record, no link naming a tag.
  const freshStart =
    !mock &&
    !inputs.embedded &&
    !fromPaylink &&
    !routeHandle &&
    !openRecord &&
    !resuming &&
    !recoveryVisit &&
    !hasRouteGrant() &&
    !session.identity.get().value
  // A tag settled on before a reload: a kept draw or a past user's pick is still the drawn offer.
  const chosen = draftTag ? signup.state.get().chosenTag : undefined
  const restored =
    chosen && (chosen.route === "paid" || chosen.tag === draftTag) ? chosen : undefined
  // "Create Account", tapped while the wallet started: busy from the first frame.
  const startedBeforeBoot = freshStart && session.page.preBoot.taps.get().create

  const state = memoryStore<SignupState<P>>({
    step:
      mock?.step ??
      (openRecord ? "pending" : fromPaylink ? (ticketAttempt ? "terms" : "tag") : "invite"),
    handle:
      normalizeTag(
        restored?.tag ??
          draftTag ??
          mock?.handle ??
          routeHandle ??
          openRecord?.tag ??
          ticketAttempt?.tag ??
          "",
      ) ?? "",
    route: restored?.route ?? (draftTag ? "random" : undefined),
    chosenTag: restored?.tag,
    pickingName: false,
    inviteBusy: startedBeforeBoot,
    invite: storedInvite(platform.storage.deviceStash),
    modalBusy: mock?.busy ?? false,
    busyPhase: "passkey",
    ...mock?.state,
    busy: 0,
    retrying: false,
    reading: false,
    entryFailed: false,
    claimLeft: false,
    freshClaim: preview.claim,
    oxideAccount: openRecord?.account,
    ticketAttempt,
    recovered: false,
  })
  const dispatch = (event: SignupEvent<P>) => state.set(signupTransition(state.get(), event))
  const s = () => state.get()

  /** The tag step's field, or the invitation's, which shows without a draw or a fresh start. */
  const typed = memoryStore(
    normalizeTag(fromPaylink ? s().handle : routeHandle ?? openRecord?.tag ?? "") ?? "",
  )
  const tagInput = tagField(deps.session.page, typed, { signup, routeHandle }, state, ({ step }) =>
    step === "invite" ? !draftTag && !freshStart : step === "tag",
  )
  /** A return to the tag step shows the tag the signup holds, as the step's first showing does. */
  let shownStep = s().step
  const reseedTag = () => {
    const { step, handle } = s()
    if (step === "tag" && shownStep !== "tag") typed.set(handle)
    shownStep = step
  }

  /** Each command's abort: a newer run of it, the user's cancel, or the screen leaving ends it. */
  let invite = new AbortController()
  let draw = new AbortController()
  let op = new AbortController()
  const restart = (c: AbortController) => (c.abort(), new AbortController())
  let fastRefusals = 0
  let attempted: CreateAttempt<P> | undefined
  let lastAttempt: PasskeyAttemptContext | undefined
  /** The option the ticket signup's own sheet picked: the gate then holds no sheet of its own. */
  let unheld: { choice: P["choice"]; supported: readonly string[] } | undefined
  /** How the next creation's sheet opens: a refusal's way back, or a closed prompt's. */
  let reopen: { openOn: P["choice"]; reopened?: P["reopen"] } | undefined
  let restartId: string | undefined
  let createAttempts = 0
  let completed = false
  let failedEntry: (() => Promise<void>) | undefined
  let paylinkSettling = false
  let renewalRefused = false
  let startedAt = session.page.now()
  const attempts = new Map<PasskeyAttempt<P>, AbortController>()
  /** The manual sweep on the deposit sheet runs its own attempt; the sheet's exits speak for it. */
  const sweepAttempt = { current: undefined as PasskeyAttempt<P> | undefined }

  const abandonOp = () => {
    op = restart(op)
    fastRefusals = 0
  }
  /** Every running attempt, or with `current` only those of the running op. */
  const markAttempts = (cause: "userCancelled" | "superseded" | "unmounted", current = false) => {
    for (const [attempt, of] of attempts) if (!current || of === op) attempt[cause]()
    if (!current) sweepAttempt.current?.[cause]()
  }
  const passkeyAttempt = <T>(
    context: PasskeyAttemptContext,
    fn: (scope: unknown, attempt: PasskeyAttempt<P>) => Promise<T>,
  ): Promise<T> => {
    // The gate this attempt takes cancels whatever was waiting on it: the older ones are replaced.
    markAttempts("superseded")
    lastAttempt = context
    const attempt = io.telemetry().begin(context)
    attempts.set(attempt, op)
    return attempt.run((scope) => fn(scope, attempt)).finally(() => attempts.delete(attempt))
  }
  const handOff = (keys: OnboardingKeys) =>
    (session = front.signIn(session).handOff(session, keys.account))
  const reuse = (
    address: string,
    hints: Parameters<typeof reusePasskeyAccount>[3],
    signal?: AbortSignal,
  ) => {
    const wallet = valueOf(session.wallet)
    if (!wallet) throw new WalletError("wallet.notReady")
    return passkeyAttempt(REUSE_PASSKEY, (scope) =>
      io.reuse(wallet, front.signIn(session), address, hints, latest().gate.gate, signal, scope),
    )
  }

  const go = (to: string) =>
    latest().navigate(to, {
      replace: true,
      ...(latest().next ? { state: { next: latest().next } } : {}),
    })
  /** The claim was asked for to fund the account: Home opens on its deposit. */
  let fundNext = false
  // A leftover inbound stash still claims on Home, unless a signup's own claim is spending it.
  /** Where an entry lands: Home, unless the visit came for another page. */
  // A signup from another page, such as a request to pay, activates on Home first and goes back
  // there once the account is live: the page needs the account to act for it.
  let homeFirst = false
  const destination = (claimPending = nameClaimPending(session)) => {
    if (homeFirst || peekClaimStash(platform.storage.tabStash)) return "/"
    const { next } = latest()
    if (next === undefined || !claimPending) return next ?? "/"
    stashAfterActivation(platform.storage.tabStash, next)
    homeFirst = true
    return "/"
  }
  const intoWallet = () => go(destination())
  /** Every signup exit into the wallet; the entry is reported for the account's first one only. */
  const enterWallet = () => {
    const report = () =>
      io.fireOnboarding("wallet_entered", { entry: fromPaylink ? "ticket" : entryCohort })
    if (session.identity.get().value?.address === undefined) report()
    // Only the account's first entry reports; a mark that cannot be read is not a first.
    else
      void bestEffort(
        "unknown",
        session.accountRecord?.apply({ type: "entered" }) ?? Promise.resolve(undefined),
      ).then((first) => first && report())
    intoWallet()
  }

  /** The record the pending step shows: a dev preview's, else the live one this signup watches. */
  const record = (): PendingRegistrationRecord | null => {
    if (preview.record) return preview.record
    const records = loadedRegistrations(session.registrations)
    const { oxideAccount, handle, ticketAttempt } = s()
    const pinned = oxideAccount ? latestRegistration(records, oxideAccount) : null
    if (!fromPaylink) return latestOpenRegistration(records) ?? pinned
    const address =
      ticketAttempt && !isTicketSignupCreating(ticketAttempt) ? ticketAttempt.l2Address : undefined
    const matching = ticketFragment
      ? ticketSignupRegistration(session, ticketFragment, address)
      : null
    // Keep this session's record through settlement or a paused-ticket fallback.
    return (
      matching ??
      (pinned &&
      pinned.tag === handle &&
      (!address || pinned.l2Address.toLowerCase() === address.toLowerCase())
        ? pinned
        : null)
    )
  }
  const inAppHold = () => front.inAppHold()
  /** The pending step prices the record's own route; the terms step and the claim, the tag's. */
  const expectedEarned = () => {
    const rec = record()
    if (s().step === "pending" && rec && !mock) return expectsEarned(rec)
    const terms = rec ? loadRegistrationTerms(session.registrations, rec.account, rec.tag) : null
    const { route } = s()
    return (
      terms?.earnedExpected === true ||
      (rec !== null && hasDepositAdmission(front.admissionRules, session.sipaDeposits, rec)) ||
      route === "random" ||
      route === "past_user" ||
      (fromPaylink && ticketRoute() === "past_user")
    )
  }

  /** The pending step's commands: failures open the error modal and reach analytics. */
  const run = async (fn: () => Promise<void>, action: string, context: string) => {
    dispatch({ type: "busy", delta: 1 })
    try {
      await fn()
    } catch (e) {
      io.report(e, context)
      actionFailed(io.fire, action, e)
    } finally {
      dispatch({ type: "busy", delta: -1 })
    }
  }

  // ponytail: dev mock — spin briefly, then advance; no backend, no analytics.
  const mockAdvance = () => {
    op = restart(op)
    const { signal } = op
    dispatch({ type: "claiming" })
    const { now, seconds } = session.page
    void clockPasses(seconds, now() + 200_000, signal).then((passed) => {
      if (!passed) return
      dispatch({ type: "opEnded" })
      enterWallet()
    })
  }

  const logIn = () => {
    const note = s().inviteNote
    const taken = note?.kind === "taken" ? note.handle : undefined
    go(taken ? `/enter?handle=${encodeURIComponent(taken)}` : "/enter")
  }

  /** "Activate account": the claim-status read gates create vs. already-claimed. */
  const unlockAccess = async (typedHandle: string) => {
    const handle = normalizeTag(typedHandle) ?? ""
    if (mock) {
      dispatch({ type: "settled", handle, route: s().route, chosen: s().chosenTag })
      return dispatch({ type: "to", step: "terms" })
    }
    invite = restart(invite)
    const { signal } = invite
    dispatch({ type: "checking", handle })
    try {
      const status = await io.getClaimStatus(session.page, handle)
      if (signal.aborted) return
      io.fireOnboarding("onboarding_handle_checked", {
        status: status === "claimed" ? "taken" : "available",
      })
      if (status !== "claimed") {
        // Only this ticket's reservation can be abandoned when the visitor changes its tag.
        const open = record()
        if (fromPaylink && open && open.tag !== handle && !hasCustody(open))
          await abandonPendingRegistration(session, open.account)
      }
      dispatch({ type: "checked", taken: status === "claimed" })
      if (status === "claimed") return
      if (s().keys) void claimTagStep()
      // On a phone the tag step's claim button is the passkey's button: the welcome step runs it.
      else if (fromPaylink && platform.passkey.onPhone() && platform.passkey.supported())
        void continueSignup()
    } catch (err) {
      if (signal.aborted) return
      actionFailed(io.fire, "unlock_access", err)
      dispatch({ type: "inviteFailed", note: { kind: "unverified", error: err } })
    }
  }

  /** Abandons the handle-availability read: a settled response after this becomes a no-op. */
  const cancelUnlock = () => {
    invite = restart(invite)
    dispatch({ type: "inviteSettled" })
  }

  /** An open stashed link, which a signup started here picks its name on instead of a draw. */
  const stashedLinkOpen = () => {
    const wallet = valueOf(session.wallet)
    const contractService = valueOf(session.contractService)
    return fromPaylink || !wallet || !contractService
      ? Promise.resolve(null)
      : openStashedLink({ session, wallet, contractService })
  }
  /** The link's own signup, which pays for the name when the link can. */
  const toLinkSignup = (fragment: string) =>
    latest().navigate(`/link#${fragment}`, { replace: true, state: RECEIVE_TO_ACCOUNT })

  /** The settled tag, kept for the tab; a draw still in flight changes nothing after it. */
  const choose = (chosen: ChosenTag | undefined, handle = s().handle) => {
    draw = restart(draw)
    signup.setChosenTag(chosen)
    dispatch({ type: "settled", route: chosen?.route ?? s().route, handle, chosen: chosen?.tag })
  }

  /** "Create Account": the claim server draws the tag, and the passkey and claim run at once. */
  const createDrawnWallet = async () => {
    invite = restart(invite)
    const { signal } = invite
    dispatch({ type: "checking", handle: s().handle })
    io.fireOnboarding("onboarding_create_attempted", {
      attempt: ++createAttempts === 1 ? "1" : "2+",
    })
    try {
      const linked = await stashedLinkOpen()
      if (signal.aborted) return
      if (linked) return toLinkSignup(linked)
      const { tag, grantToken } = await io.drawTag(session.page)
      if (signal.aborted) return
      io.fireOnboarding("onboarding_tag_drawn")
      signup.stashDrawnGrant(tag, grantToken)
      // Home holds the keep-or-choose, and the passkey runs from there.
      signup.setDrawnOffer(tag)
      latest().navigate("/")
    } catch (err) {
      if (signal.aborted) return
      const code = failureCode(err)
      if (code) {
        io.fire("action_failed", { action: "draw_tag", code })
        io.fireOnboarding("onboarding_failed", { step: "draw", code })
      }
      return dispatch({ type: "inviteFailed", note: { kind: "drawFailed" } })
    } finally {
      if (!signal.aborted) dispatch({ type: "inviteSettled" })
    }
  }

  /**
   * A passkey is made for its tag: a passkey still held, and its held backup, are given up for the
   * tag that replaced it, and the managers are asked to delete them. A saved account is kept, so
   * the next claim runs for it under the new tag. A save of the held passkey still running can
   * commit its account, so the drop stops the attempt and waits for the save: an account it
   * saved is kept, and a passkey whose save failed is given up.
   */
  const dropAccount = async (step?: Step) => {
    if (saving) {
      abandonOp()
      await Promise.allSettled([saving])
    }
    if (!made) return
    const ids = [made.credentialId, madeBackup?.credentialId]
    made = undefined
    madeBackup = undefined
    abandonOp()
    dispatch({ type: "accountDropped", ...(step && { step }) })
    for (const id of ids) if (id) front.discardPasskey(id)
  }

  /** Swaps the shown tag for another draw, dropping any kept or picked one. */
  const rerollDrawnTag = async () => {
    draw = restart(draw)
    const { signal } = draw
    try {
      const { tag, grantToken } = await io.drawTag(session.page)
      if (signal.aborted) return
      io.fireOnboarding("onboarding_tag_drawn", { shuffle: true })
      signup.stashDrawnGrant(tag, grantToken)
      signup.setDrawnOffer(tag)
      signup.setChosenTag(undefined)
      dispatch({ type: "settled", route: s().route, handle: s().handle })
      await dropAccount()
    } catch (err) {
      actionFailed(io.fire, "draw_tag", err)
      if (!signal.aborted) dispatch({ type: "inviteFailed", note: { kind: "drawFailed" } })
    }
  }

  /** Keeps the drawn tag: the passkey and the claim run under it. */
  const keepDrawnTag = () => {
    const drawn = latest().draftTag
    // A past user's pick became the draft, so a reload keeps it free.
    const route = drawn && pastUser.state.get().verified?.tag === drawn ? "past_user" : "random"
    choose(drawn ? { tag: drawn, route } : undefined, normalizeTag(drawn || "") ?? "")
  }

  /** Home's passkey step: the passkey and the claim run under the chosen tag. */
  const createChosenAccount = () => {
    // A shuffle still in flight would replace the grant the claim spends.
    draw = restart(draw)
    // An in-app browser holds at the terms sheet, which explains why no passkey can start.
    if (inAppHold()) return dispatch({ type: "to", step: "terms" })
    dispatch({ type: "to", step: "create" })
    void createAccountStep()
  }

  /**
   * The visitor's own tag: free for a past user, else paid. A past user's proof earns its grant only
   * at the claim, so every pick before it stays free, and after it only the tag it was spent on.
   */
  const pickOwnTag = async (name: string) => {
    const verified = pastUser.state.get().verified
    const free = pastUserPickFree(verified, name)
    if (verified && free) {
      pastUser.setVerified({ ...verified, tag: name })
      // The pick is what a reload resumes.
      signup.setDrawnOffer(name)
    }
    choose({ tag: name, route: free ? "past_user" : "paid" }, name)
    io.fireOnboarding("name_route_chosen", { route: free ? "past_user" : "pay" })
    await bestEffort("unknown", dropAccount())
    // A past user may pick before any draw: Home then hosts the signup from the pick.
    if (verified && free && !latest().draftTag) latest().navigate("/")
  }

  /** Every ticket claim retry must use its durable account binding and loaded account stores. */
  const resumeTicketWithKeys = async (keys: OnboardingKeys, before = session) => {
    if (!fromPaylink || !ticketFragment) return false
    const ticketId = linkIdentity(ticketFragment)
    const binding = loadTicketSignupAccount(session, config.rpId, ticketId)
    const address = keys.account.getAddress().toString()
    if (!binding || binding.l2Address.toLowerCase() !== address.toLowerCase())
      throw new WalletError("onboarding.signupUnsaved")
    dispatch({ type: "ticketAttempt", attempt: binding })
    if (platform.session.reloadIfSessionSwitched(before, address)) {
      abandonOp()
      return true
    }
    const pending = ticketSignupRegistration(session, ticketFragment, address)
    const { handle } = s()
    if (pending) {
      dispatch({ type: "resumed", account: pending.account, handle: pending.tag })
      return true
    }
    if (!handle) {
      dispatch({ type: "to", step: "tag" })
      return true
    }
    if (binding.tag !== handle)
      await saveTicketSignupAccount(session, config.rpId, ticketId, { ...binding, tag: handle })
    return false
  }

  /** A claim landed: a kept tag is confirmed, and the tab's stashed choice has served. */
  const settleClaim = async (route: RegistrationRoute | undefined) => {
    // Kept at signup, or the reservation a restarted signup holds: the tag is settled, so its
    // address may be broadcast.
    const claimed = route === "random" || route === "past_user" || restarted ? record() : null
    if (claimed) await session.confirmTag(claimed)
    // The account is entered: Home stops hosting the signup and opens on it.
    if (
      platform.session.enteredIdentity(
        session.identity.get(),
        session.device.get().passkeyMap,
        config.rpId,
      )
    )
      signup.setDrawnOffer(undefined)
    signup.setTagDraft("")
    signup.setChosenTag(undefined)
  }

  /**
   * The passkey a signup made and holds in memory. Its account is saved when the claim needs it, so
   * a tag changed before then signs no account out and the page serves one account.
   */
  let made: MadePasskey | undefined
  /** The backup made for the held passkey, or one whose save failed: the claim saves it first. */
  let madeBackup: MadeSignupBackup | undefined
  /** Moves the saved account to the two-key set of a backup still held. */
  const withBackup = async (keys: OnboardingKeys): Promise<OnboardingKeys> => {
    const held = madeBackup
    if (!held) return keys
    const saved = await held.save({ session, keys, tag: s().handle })
    if (madeBackup === held) madeBackup = undefined
    session = saved.session
    const next = await collectOnboardingKeys(session, saved.account)
    const address = next.account.getAddress().toString()
    dispatch({ type: "keys", keys: next, address, created: address, recovered: s().recovered })
    return next
  }
  const defersAccount = front.signupBackup !== undefined && !fromPaylink
  /** The held passkey's save while it runs; a cancel leaves it running, since it can still commit. */
  let saving: Promise<OnboardingKeys> | undefined
  /** Saves the held passkey's account, and hands it to the session. A save still running is reused. */
  const saveMade = (held: MadePasskey): Promise<OnboardingKeys> => {
    if (saving) return saving
    const run = (async () => {
      const wallet = valueOf(session.wallet)
      if (!wallet) throw new WalletError("wallet.notReady")
      const built = await io.saveMadeAccount(
        { wallet, authService: session.auth, accounts: () => front.signIn(session).accounts() },
        held,
        () => {},
        { prod: config.network !== Network.SANDBOX },
      )
      if (made === held) made = undefined
      session = front.signIn(session).handOff(session, built)
      const keys = await collectOnboardingKeys(session, built)
      const address = built.getAddress().toString()
      // In hand before the backup is saved: a retry after its failure claims with these.
      dispatch({ type: "keys", keys, address, created: address, recovered: s().recovered })
      return withBackup(keys)
    })()
    saving = run
    const settled = () => void (saving = undefined)
    void run.then(settled, settled)
    return run
  }

  /** Home's backup button asked for the keys: the passkey card opens on its backup picker. */
  let backupNext = false
  /** The passkey card for the session's passkey, on the picker when a backup was asked for. */
  const showPasskey = (backup: SignupBackupFront) => {
    const pick = backupNext
    backupNext = false
    const passkey = made ? backup.madePasskeyOf(session, made) : backup.passkeyOf(session)
    dispatch({ type: "passkeyReady", passkey })
    if (pick) toBackup()
  }

  /** The backup picker. A phone has nothing to pick, so its prompt opens on the same tap. */
  const toBackup = () => {
    dispatch({ type: "backupPick" })
    if (!platform.passkey.onLaptop()) void addBackup()
  }

  /**
   * Acquires the account keys, then claims the tag on the same spinner. Keys a cancelled ceremony
   * still made are kept, so the next click claims with no second prompt.
   */
  const acquireAndClaim = async (
    acquire: (signal: AbortSignal) => Promise<OnboardingKeys | undefined>,
  ) => {
    if (s().keys) return claimTagStep()
    op = restart(op)
    const ran = op
    const { signal } = ran
    const before = session
    lastAttempt = undefined
    const held = made
    // A pick the screen's own sheet took carries its warning in; every other run starts clean.
    dispatch(held ? { type: "claiming" } : { type: "creating", keepWarning: unheld !== undefined })
    try {
      const elapsed = lapTimer(session.page.now)
      const keys = held ? await saveMade(held) : await acquire(signal)
      // The passkey is made and held: its card shows, and its account waits for the claim.
      if (!keys) {
        if (ran !== op) return
        fastRefusals = 0
        if (front.signupBackup) showPasskey(front.signupBackup)
        return
      }
      const address = keys.account.getAddress().toString()
      dispatch({ type: "keys", keys, address, recovered: s().recovered })
      if (ran !== op) return
      fastRefusals = 0
      const { handle, route } = s()
      const claimRoute = handle ? (fromPaylink ? ticketRoute() : route) : undefined
      // Sent before a ticket resume or session reload can leave the page: the request outlives it.
      // A restarted signup's account was created by its first run, and its sign-in was reported.
      if (!restarted)
        io.fireOnboarding("onboarding_account_created", {
          duration_ms: elapsed(),
          mode: held || lastAttempt === CREATE_PASSKEY ? "create" : "enter",
          route: claimRoute,
        })
      if ((await resumeTicketWithKeys(keys, before)) || ran !== op || signal.aborted) return
      if (platform.session.reloadIfSessionSwitched(before, address)) return abandonOp()
      // A passkey this tab just created shows its protection, and may take a backup, before the
      // claim commits the account's address.
      if (front.signupBackup && (lastAttempt === CREATE_PASSKEY || backupNext || restarted))
        return showPasskey(front.signupBackup)
      dispatch({ type: "claiming" })
      await claimAndApply(keys, claimRoute)
      await settleClaim(route)
    } catch (err) {
      if (ran !== op || isGateCancelled(err) || signal.aborted) return
      // An unreadable attempt leaves the original error, shown below.
      if (fromPaylink)
        bestEffortSync(
          "unknown",
          () => dispatch({ type: "ticketAttempt", attempt: readTicketAttempt() }),
          undefined,
        )
      if (s().keys) return claimFailed(err)
      const code = failureCode(err)
      if (code) {
        io.fire("action_failed", { action: "create_account", code })
        if (!PASSKEY_STEP_CODE.test(code))
          io.fireOnboarding("onboarding_failed", { step: "account", code })
      }
      const creating = lastAttempt === CREATE_PASSKEY
      // Only a fresh create can start again in another browser: a reuse, or any attempt in a
      // browser that holds an account, needs an account that browser doesn't have.
      const classified = classifyCreateFailure(session.page.platform, err, {
        attempted: creating ? attempted : undefined,
        portable: creating && !session.identity.get().value,
        fastRefusals,
      })
      attempted = undefined
      fastRefusals = classified.fastRefusals
      const { failure } = classified
      if (failure.kind === "refusal")
        dispatch({ type: "createFailed", refusal: failure.refusal, toCreate: failure.toCreate })
      else if (failure.kind === "error") dispatch({ type: "createFailed", error: failure.error })
      else if (failure.kind === "reopen") {
        restartId = failure.restart
        reopen = { openOn: failure.openOn, reopened: failure.reopened }
        void createAccountStep()
      }
      // A phone's closed prompt goes back to the button it opened from, which for a draft is Home's.
      else if (draftTag) closeToInvite()
    } finally {
      if (ran === op) dispatch({ type: "opEnded" })
    }
  }

  /** The backup passkeys this signup tried to create. */
  let backupAttempts = 0
  /**
   * Creates the backup passkey and moves the account to the two-key set before any claim. A backup
   * in the sign-up passkey's own manager, or one whose credential id no backup key can carry, is
   * refused, and the picker shows again.
   */
  const addBackup = async (choice?: BackupAddChoice) => {
    if (mock)
      return dispatch({ type: "backupAdded", passkey: { securityKey: true, deviceBound: true } })
    const { keys, handle } = s()
    const backup = front.signupBackup
    const held = made
    if (!backup || (!keys && !held) || s().backupBusy) return
    op = restart(op)
    const ran = op
    dispatch({ type: "backupBusy", on: true })
    try {
      // A held passkey's backup is held with it: the claim saves both.
      if (held) {
        const madeOne = await backup.make({
          session,
          made: held,
          tag: handle,
          attempt: ++backupAttempts,
          ...(choice && { choice }),
          signal: ran.signal,
        })
        if (ran !== op || made !== held) return
        madeBackup = madeOne
        return dispatch({ type: "backupAdded", passkey: madeOne.passkey })
      }
      if (!keys) return
      const added = await backup.add({
        session,
        keys,
        tag: handle,
        attempt: ++backupAttempts,
        ...(choice && { choice }),
        ...(fromPaylink && ticketFragment && { ticketId: linkIdentity(ticketFragment) }),
        signal: ran.signal,
      })
      if (ran !== op) return
      session = added.session
      const next = await collectOnboardingKeys(session, added.account)
      const address = next.account.getAddress().toString()
      const created = s().created !== undefined ? address : undefined
      dispatch({ type: "keys", keys: next, address, created, recovered: s().recovered })
      dispatch({ type: "backupAdded", passkey: added.passkey })
    } catch (err) {
      if (ran !== op) return
      // A phone's closed prompt goes back to the Add it opened from.
      if (platform.passkey.isCancelled(err)) {
        if (!platform.passkey.onLaptop()) dispatch({ type: "to", step: "ready" })
        return
      }
      if (err instanceof WalletError && err.code === "passkey.backupRefused") {
        if (err.data?.kind === "same-manager")
          return dispatch({ type: "backupRefused", refusal: "same-manager" })
        // Any other refused backup shows the card a refused sign-up passkey shows; the card words a
        // provider's under the unsupported-provider title, without its own.
        return dispatch({
          type: "backupRefusal",
          refusal: { code: err.code, data: err.data, cause: err },
        })
      }
      actionFailed(io.fire, "add_backup_passkey", err)
      if (err instanceof BackupCredentialIdLengthError)
        return dispatch({ type: "backupRefused", refusal: "credential-too-long" })
      dispatch({ type: "backupFailed", error: err })
    } finally {
      if (ran === op) dispatch({ type: "backupBusy", on: false })
    }
  }

  /**
   * The restarted signup's way back to the backup its first run added: the browser lists the
   * account's passkeys, the master key is sealed again to the one picked, and the account moves to
   * the set the first run derived, the sign-up passkey first. A pick the backup gates refuse stays
   * on the passkey-ready card with its reason.
   */
  const useExistingBackup = async () => {
    const { keys, handle } = s()
    const backup = front.signupBackup
    if (!backup || !keys || s().backupBusy) return
    op = restart(op)
    const ran = op
    dispatch({ type: "backupBusy", on: true })
    try {
      const added = await backup.useExisting({
        session,
        keys,
        tag: handle,
        attempt: ++backupAttempts,
        signal: ran.signal,
      })
      if (ran !== op) return
      session = added.session
      const next = await collectOnboardingKeys(session, added.account)
      const address = next.account.getAddress().toString()
      dispatch({ type: "keys", keys: next, address, recovered: s().recovered })
      dispatch({ type: "backupAdded", passkey: added.passkey })
    } catch (err) {
      if (ran !== op || platform.passkey.isCancelled(err)) return
      if (
        err instanceof WalletError &&
        (err.code === "passkey.existingBackupRefused" ||
          (err.code === "passkey.backupRefused" && err.data?.kind !== "same-manager"))
      )
        return dispatch({
          type: "existingBackupRefused",
          refusal: { code: err.code, data: err.data, cause: err },
        })
      const code = failureCode(err)
      if (code) io.fire("action_failed", { action: "use_existing_backup", code })
      dispatch({ type: "backupFailed", error: err })
    } finally {
      if (ran === op) dispatch({ type: "backupBusy", on: false })
    }
  }

  /** A claim that failed after the keys: a refused name steers back, anything else can retry. */
  const claimFailed = (err: unknown, current = true) => {
    const code = failureCode(err)
    if (code) {
      io.fire("action_failed", { action: "claim_tag", code })
      io.fireOnboarding("onboarding_failed", { step: "claim", code })
    }
    if (current && !steerAfterNameRefusal(err)) dispatch({ type: "claimFailed", error: err })
  }

  /** The split's decision at the user's last tap; work after the tap never reads a newer quote. */
  let tapped: SpeedDecision | undefined
  const onTap =
    <A extends unknown[], R>(command: (...args: A) => R) =>
    (...args: A): R => {
      tapped = latest().ticketSpeed?.decision
      return command(...args)
    }
  const commitTicketSpeed = async (decided: SpeedDecision | undefined) =>
    commitSpeed(platform.storage.tabStash, session.registrations, record(), decided)

  /**
   * A new ticket signup creates a passkey; an interrupted one recovers only its bound account.
   * Ordinary signup reuses a nameless identity's account, or the account of a key this tab still
   * holds, instead of minting a second one.
   */
  const createAccountStep = () => {
    if (mock) return mockAdvance()
    // The attempt a closed prompt left `creating` is restarted by this pick. A held payment opens
    // no sheet, so the way back to one is dropped.
    const restarting = restartId
    restartId = undefined
    if (latest().ticketHeld) {
      reopen = undefined
      return
    }
    if (fromPaylink) {
      tapped ??= latest().ticketSpeed?.settle()
      void bestEffort("unknown", commitTicketSpeed(tapped))
    }
    const identity = session.identity.get().value
    const namelessAddress = identity && !identity.handle ? identity.address : undefined
    const { handle } = s()
    return acquireAndClaim(async (signal) => {
      const ticket = fromPaylink ? peekTicketSignup(platform.storage.tabStash) : null
      if (fromPaylink && !ticket) throw new WalletError("onboarding.linkMissing")
      const ticketId = ticket ? linkIdentity(ticket.fragment) : undefined
      const adopt = async (address: string, hints: Parameters<typeof reusePasskeyAccount>[3]) => {
        const keys = await reuse(address, hints, signal)
        if (!signal.aborted) handOff(keys)
        return keys
      }
      if (ticketId && !restarting) {
        const prior = loadTicketSignupAccount(session, config.rpId, ticketId)
        if (prior) {
          // A bound ticket signs in: the sheet's pick and its warning were for a creation.
          unheld = undefined
          dispatch({ type: "warning" })
          return adopt(prior.l2Address, { credentialId: prior.credentialId })
        }
      }
      // A cached key is proved against the account it names before it is handed back.
      const fromCache = async () => {
        const cached = await session.auth.recoverFromCache()
        if (!cached?.expectedAddress) return undefined
        // A key a payment link's signup made belongs to that link's signup, named for its tag.
        if (!fromPaylink && boundToTicketSignup(session, config.rpId, cached.credentialId))
          return undefined
        return adopt(cached.expectedAddress, { credentialId: cached.credentialId })
      }
      // Resuming continues this session's signup, so its own key goes before any identity.
      if (!fromPaylink && resuming) {
        const keys = await fromCache()
        if (keys) return keys
      }
      if (!fromPaylink && namelessAddress) {
        // The session's own passkey, else the chooser; a tab with no session takes the record
        // that opened this account.
        const { credentialId, storageId } = session.device.get()
        return adopt(
          namelessAddress,
          storageId
            ? credentialId
              ? { credentialId }
              : { discover: true, chooser: true }
            : { credentialId: await session.auth.rootCredentialId(namelessAddress) },
        )
      }
      // A stored identity means an account here already: a fresh signup adopts no cached key.
      if (!fromPaylink && !identity && !resuming) {
        const keys = await fromCache()
        if (keys) return keys
      }
      // A resumed signup's passkey exists: with nothing here naming it, /enter finds it again.
      if (!fromPaylink && resuming) {
        go(handle ? `/enter?handle=${encodeURIComponent(handle)}` : "/enter")
        // Abandoned as a cancel is, so leaving raises nothing and leaves no spinner.
        abandonOp()
        dispatch({ type: "opEnded" })
        throw new WalletError("aborted", "resuming through the recovery screen")
      }
      // A ticket-funded signup proves its golden ticket in this PXE before the NameClaim.
      const wallet = valueOf(session.wallet)
      if (fromPaylink && !wallet) throw new WalletError("wallet.notReady")

      const account = await passkeyAttempt(CREATE_PASSKEY, async (scope, attempt) => {
        // A sheet's pick and a way back to it each serve one gate call.
        const pick = unheld
        unheld = undefined
        const back = reopen
        reopen = undefined
        const { choice, route, reach, creation } = await latest().gate.gate({
          purpose: "create",
          ...(pick ? { unheld: pick } : {}),
          ...back,
        })
        const gated = fromPaylink ? afterGate(tapped, latest().ticketSpeed?.decision) : tapped
        if (gated !== tapped) {
          tapped = gated
          void bestEffort("unknown", commitTicketSpeed(gated))
        }
        // A route means a laptop creation, the only gate that checks for a phone.
        if (route) attempt.noteSheet({ reach, choice })
        const tried: CreateAttempt<P> = { choice, route, reach, creation }
        attempted = tried
        if (ticketId && restarting) {
          await restartTicketSignupAccount(session, config.rpId, ticketId, restarting)
          dispatch({ type: "ticketAttempt", attempt: null })
        }
        const begun = ticketId
          ? await beginTicketSignupAccount(session, config.rpId, ticketId, handle)
          : null
        if (begun) {
          dispatch({ type: "ticketAttempt", attempt: begun })
          tried.ticketAttemptId = begun.attemptId
        }
        session.auth.useLaptopCreation(creation ?? platform.passkey.unprobed.creation, choice)
        // Counted when the creation is asked for: a held sheet or a refused ticket restart is none.
        if (fromPaylink) {
          io.fireOnboarding("onboarding_create_attempted", {
            attempt: ++createAttempts === 1 ? "1" : "2+",
            entry: "ticket",
          })
        }
        if (!wallet) throw new WalletError("wallet.missing")
        const status = front.attemptStatus(scope)
        const passkey = await io.makePasskey(session.auth, status, handle, { route, signal })
        if (defersAccount) {
          made = passkey
          return undefined
        }
        const built = await io.saveMadeAccount(
          { wallet, authService: session.auth, accounts: () => front.signIn(session).accounts() },
          passkey,
          status,
          {
            prod: config.network !== Network.SANDBOX,
            ...(begun && ticketId
              ? {
                  onAccountCreated: (created: { credentialId: string; l2Address: string }) =>
                    completeTicketSignupAccount(
                      session,
                      config.rpId,
                      ticketId,
                      begun.attemptId,
                      created,
                    ),
                }
              : {}),
          },
        )
        session = front.signIn(session).handOff(session, built)
        return built
      })
      if (!account) return undefined
      dispatch({ type: "keys", created: account.getAddress().toString(), recovered: s().recovered })
      return collectOnboardingKeys(session, account)
    })
  }

  /**
   * What the paylink a past user's check handed out pays toward the deposit: its note's amount,
   * while the link is unclaimed, holds a voucher for the funding claim, and no other link waits in
   * the tab. Undefined otherwise, and the signup asks for a deposit as any other.
   */
  const pastUserLinkDeposit = async (fragment: string): Promise<LinkDeposit | undefined> => {
    const waiting = peekClaimStash(platform.storage.tabStash)
    if (waiting !== null && waiting !== fragment) return undefined
    const read = (await bestEffort("paylink.statusUnread", session.linkStatus(fragment).read()))
      ?.link
    if (read?.status !== "unclaimed" || read.baseUnits === undefined) return undefined
    const uses = await bestEffort(
      "paylink.voucherUnread",
      session.linkVouchers(fragment, read.tokenAddress, VOUCHER_ANSWER_MS).read(),
    )
    if (!uses) return undefined
    return {
      fragment,
      amount: read.baseUnits,
      proverTip: 0n,
      ...(read.senderTag ? { senderTag: read.senderTag } : {}),
      pastUser: true,
    }
  }

  /** Claims the tag in the session the keys were handed to, then routes the outcome. */
  const claimAndApply = async (
    keys: OnboardingKeys,
    route?: RegistrationRoute,
    replacing?: { refunded?: PendingRegistrationRecord; replaced?: PendingRegistrationRecord },
  ) => {
    const wallet = valueOf(session.wallet)
    if (!wallet) throw new WalletError("wallet.notReady")
    if (fromPaylink) await commitTicketSpeed(tapped)
    const ticketMarker = fromPaylink ? peekTicketSignup(platform.storage.tabStash) : null
    const elapsed = lapTimer(session.page.now)
    const lap = lapTimer(session.page.now)
    dispatch({ type: "stage" })
    // Every key this screen holds was handed to the session it claims in.
    handOff(keys)
    const { handle } = s()
    const tag = replacing?.refunded?.tag ?? replacing?.replaced?.tag ?? handle
    const verified = pastUser.state.get().verified
    if (route === "past_user" && verified && !signup.grantToken(tag)) {
      const token = await front.grantPastUser(verified, tag)
      pastUser.setVerified({ ...verified, tag, spent: true })
      signup.stashDrawnGrant(tag, token)
    }
    // The check's link pays the deposit whatever tag the past user took.
    const pastUserLink = replacing || ticketMarker ? undefined : verified?.fragment
    const outcome = await io.claimTag(
      front.askRules,
      session,
      tag,
      keys,
      config,
      wallet,
      replacing
        ? undefined
        : (stage) => {
            dispatch({ type: "stage", stage })
            if (isRegistrationStage(stage))
              io.fireOnboarding("onboarding_oxide_stage", { stage, prev_stage_ms: lap() })
          },
      replacing ? true : expectedEarned(),
      replacing?.refunded,
      replacing?.replaced,
      replacing ? null : ticketMarker?.paid ? null : ticketMarker,
      replacing
        ? undefined
        : ticketMarker
        ? linkDeposit(ticketMarker)
        : pastUserLink
        ? await pastUserLinkDeposit(pastUserLink)
        : undefined,
      route,
    )
    // The link enters the tab once the registration names it: before that, the tab would read it
    // as a link the visitor opened.
    if (pastUserLink) offerClaimLink(platform.storage.tabStash, pastUserLink, true)
    // Confirmed on-chain only: a submitted op's is the detection tick's to report.
    if (outcome.kind === "custody" && !replacing) {
      io.fireOnboarding("onboarding_tag_claimed", { duration_ms: elapsed() })
      // No detection tick runs for a record that closes here, so this caches the claim.
      cacheConfirmedNameClaim(session.nameClaims, session.page, {
        account: outcome.oxideAccount,
        tag: handle,
        l2Address: keys.account.getAddress().toString(),
      })
    }
    await applyClaimOutcome(outcome)
  }

  /** Every claim outcome enters: Home asks for a deposit still owed, and claims a ticket's link. */
  const applyClaimOutcome = async (outcome: ClaimTagOutcome) => {
    dispatch({ type: "claimed", account: outcome.oxideAccount })
    if (outcome.kind === "custody") return enter(s().handle, true)
    const ticket = fromPaylink ? peekTicketSignup(platform.storage.tabStash) : null
    if (ticket?.paid) {
      // A link that cannot cover the name's own price is claimed on Home as any other.
      if (!outcome.depositLink) clearTicketSignup(platform.storage.tabStash)
    } else if (ticket && !wireTermsFundTicket(outcome.claim.terms)) {
      if (!outcome.ticketUnavailable) {
        await abandonPendingRegistration(session)
        throw new WalletError("registration.ticketRefused")
      }
      // Tickets paused: the signed price stands, and Home claims the link as any other.
      clearTicketSignup(platform.storage.tabStash)
      io.fire("paylink_ticket_paused")
      dispatch({ type: "note", note: { kind: "ticketPaused" } })
    }
    dispatch({ type: "claimed", account: outcome.oxideAccount, claim: outcome.claim })
    return enter(s().handle, true)
  }

  /**
   * Saves the identity, then enters. A `live` signup reports its completion once, resumed unless
   * this screen's own ceremony created the account. A failed save keeps the screen, and only its
   * retry enters. A `deposit` entry asks Home for its deposit sheet, as a signup that claimed to
   * fund the account does.
   */
  const enter = async (tag: string, live: boolean, deposit = live && fundNext): Promise<void> => {
    const { oxideAccount, address: keysAddress, created } = s()
    const pinned = oxideAccount
      ? latestRegistration(loadedRegistrations(session.registrations), oxideAccount)
      : null
    const rec = live ? pinned : record()
    const address = (live ? keysAddress : undefined) ?? record()?.l2Address
    if (!address) return
    const createdHere = created === address
    if (live && !completed) {
      completed = true
      io.fireOnboarding("onboarding_completed", {
        total_duration_ms: Math.round(session.page.now() - startedAt),
        named: !!tag,
        resumed: !createdHere,
      })
    }
    const confirmed = rec?.phase === "confirmed"
    // Asked for before the identity swaps Home in, so the overlay never drops between the two. Only
    // Home shows the sheet, so an entry that lands on another page asks for none.
    // A link that pays the deposit is claimed on Home, as a ticket signup's is: no sheet asks for it.
    // The identity is not saved yet, so the open record here says whether the claim is pending.
    const funding =
      deposit &&
      !fromPaylink &&
      !isTicketSignup(rec?.terms) &&
      !confirmed &&
      destination(rec !== null || nameClaimPending(session)) === "/"
    if (funding && live) session.page.depositSheet.set(true)
    try {
      await platform.session.saveIdentity(
        session.page,
        {
          handle: tag,
          address,
          claimedAt: session.page.now(),
          ...(rec && !confirmed ? { pending: true } : {}),
        },
        STAGE_NOTHING,
      )
    } catch (e) {
      if (funding && live) session.page.depositSheet.set(false)
      failedEntry = () => enter(tag, live, deposit)
      dispatch({ type: "entry", failed: true })
      io.report(e, "onboarding:identity", {
        retry: { label: copy.retryEnter, run: () => void failedEntry?.() },
      })
      return
    }
    dispatch({ type: "entry", failed: false })
    // An account created here is new on this version: nothing older to upgrade.
    if (createdHere) markNewAccountHere(deps.session.page, address)
    if (confirmed) signup.clearGrant(tag)
    // A deposit cannot recreate missing passkey metadata: the account is recovered on /enter.
    if (
      !live &&
      !platform.session.enteredIdentity(
        session.identity.get(),
        session.device.get().passkeyMap,
        config.rpId,
      )
    )
      go(`/enter?handle=${encodeURIComponent(tag)}`)
    else {
      // A record entered from here asks for the sheet only once the wallet is where it lands.
      if (funding && !live) session.page.depositSheet.set(true)
      enterWallet()
    }
  }

  /** Claim retry. A cancel stops the spinner; a submission that lands anyway still routes. */
  const claimTagStep = async () => {
    if (mock) return mockAdvance()
    // Only the sign-up passkey may open this account's registration, and this session holds
    // another: its sign-in picks the registration up instead of claiming again.
    const { modalError } = s()
    if (
      modalError?.kind === "claim" &&
      modalError.error instanceof WalletError &&
      modalError.error.code === "account.firstPasskeyRequired"
    )
      return logIn()
    const held = s().keys
    if (!held) return dispatch({ type: "to", step: "create" })
    op = restart(op)
    const ran = op
    dispatch({ type: "claiming" })
    try {
      const keys = await withBackup(held)
      if ((await resumeTicketWithKeys(keys)) || ran !== op || ran.signal.aborted) return
      const { handle, route } = s()
      await claimAndApply(keys, handle ? (fromPaylink ? ticketRoute() : route) : undefined)
      await settleClaim(route)
      // The passkey may have been made under a tag that was then refused.
      if (handle) await labelSessionPasskey(session, handle)
    } catch (err) {
      claimFailed(err, ran === op)
    } finally {
      if (ran === op) dispatch({ type: "opEnded" })
    }
  }

  /** Cancel on a running sheet. Before a device is chosen the sheet returns to the terms. */
  const cancelModalOp = (gateOpen: boolean) => {
    markAttempts("userCancelled", true)
    const { step, busyPhase } = s()
    abandonOp()
    latest().gate.cancel()
    dispatch({
      type: "cancelled",
      toTerms: step === "create" && busyPhase === "passkey" && gateOpen,
    })
  }

  /** Back to the invitation page, retaining the name on a grant link. */
  const steerToInvite = (note?: InviteNote) => {
    abandonOp()
    latest().gate.cancel()
    dispatch({ type: "steered", note, step: fromPaylink ? "tag" : "invite" })
    const { pathname, routeHandle: tag } = latest()
    if (!pathname.startsWith("/claim")) return
    const query = resuming ? "?resume=1" : ""
    go(hasRouteGrant() && tag ? `/claim/${encodeURIComponent(tag)}${query}` : `/claim${query}`)
  }
  /** The user's own close of a sheet: back to the invitation, the running attempt cancelled. */
  const closeToInvite = () => {
    markAttempts("userCancelled")
    steerToInvite()
  }

  /** A refusal card's way back to the creation sheet, opened on `openOn`, after another try. */
  const backToSheet = async (openOn?: P["choice"]) => {
    if (latest().ticketHeld) return
    const refused = s().modalRefusal
    const shown = op
    if (
      refused?.ticketAttemptId &&
      (!(await restartTicketAttempt(refused.ticketAttemptId)) ||
        shown !== op ||
        shown.signal.aborted)
    )
      return
    unheld = undefined
    reopen = openOn ? { openOn } : undefined
    void createAccountStep()
  }

  /** A refused name goes back to the field with the reason, keys still in hand. */
  const steerAfterNameRefusal = (err: unknown): boolean => {
    if (front.pastUserUsed(err)) {
      markAttempts("superseded")
      // The proof was spent before: the pick stays at the paid price, and the check says why. A
      // paylink signup's link pays that price, and its retry claims on the ticket route.
      choose({ tag: s().handle, route: "paid" })
      if (fromPaylink) dropTicketWaiver(platform.storage.tabStash)
      pastUser.claimedAtGrant()
      steerToInvite()
      return true
    }
    if (!isNameTaken(err)) return false
    markAttempts("superseded")
    // The name is gone: the draft reopens the choice, with the refusal, for the account kept.
    choose(undefined)
    steerToInvite({ kind: "refused", error: err })
    return true
  }

  /** Keys and identity leave, and the invitation is back. `lost` names a tag someone else took. */
  const signOutTo = (lost?: string) => {
    markAttempts(lost ? "superseded" : "userCancelled")
    abandonOp()
    dispatch({ type: "opEnded" })
    dispatch({ type: "keys", keys: undefined, recovered: false })
    // Steering can leave for the campaign, so it waits until the sign-out is saved.
    void signOut(session.page, { keepPointers: true, ...(lost ? { localOnly: true } : {}) }).then(
      () => steerToInvite(lost ? { kind: "taken", handle: lost } : undefined),
      (e) => io.report(e, "onboarding:sign-out"),
    )
  }

  /** The forced resume tick; the record it leaves routes the step. Sign deps stay lazy. */
  const forcedTick = async (rec: PendingRegistrationRecord) => {
    dispatch({ type: "busyStage", stage: "checking" })
    const detection = await front.detectionDeps(session, {
      getSignDeps: async () => {
        const { keys } = s()
        const wallet = valueOf(session.wallet)
        if (!keys || !wallet) return null
        const signDeps = await retrySignDeps(session, keys, wallet.networkId, rec)
        // The terms follow a re-issued claim; a ticket's refusal is kept for the tick to report.
        const { accountService } = signDeps
        return {
          ...signDeps,
          accountService: {
            signDomain: async (...args: Parameters<typeof accountService.signDomain>) => {
              const claim = await accountService.signDomain(...args)
              if (
                rememberReissuedClaim(front.askRules, session.registrations, rec, claim)
                  .ticketRefused
              )
                renewalRefused = true
              return claim
            },
          },
        }
      },
    })
    // A failed chain read keeps the step pending; the next check retries.
    await bestEffort(
      "unknown",
      runDetectionTick(detection, {
        force: true,
        expectedRecord: { account: rec.account, nameHash: rec.nameHash },
      }),
    )
    if (renewalRefused) {
      renewalRefused = false
      dispatch({ type: "note", note: { kind: "ticketRefused" } })
    }
    dispatch({ type: "checkedAt", at: session.page.now() })
  }

  /** Reuses the passkey for `rec`'s account when this tab holds no keys. */
  const recoverKeys = async (
    rec: PendingRegistrationRecord,
    recovered: boolean,
    signal?: AbortSignal,
  ) => {
    dispatch({ type: "busyStage", stage: "passkey" })
    const before = session
    const { ticketAttempt } = s()
    const keys = await reuse(
      rec.l2Address,
      fromPaylink && ticketAttempt && !isTicketSignupCreating(ticketAttempt)
        ? { credentialId: ticketAttempt.credentialId }
        : undefined,
      signal,
    )
    if (platform.session.reloadIfSessionSwitched(before, rec.l2Address)) return undefined
    handOff(keys)
    dispatch({ type: "keys", keys, address: keys.account.getAddress().toString(), recovered })
    return keys
  }

  /** Recovers the keys when this tab holds none, then forces a tick over the open record. */
  const retryClaim = () => {
    const rec = record()
    if (!rec || s().retrying) return
    dispatch({ type: "retrying", on: true })
    return run(
      async () => {
        try {
          dispatch({ type: "note" })
          dispatch({ type: "pendingRefusal" })
          if (!s().keys) {
            op = restart(op)
            try {
              if (!(await recoverKeys(rec, true, op.signal))) return
            } catch (err) {
              if (isGateCancelled(err)) return
              if (err instanceof WalletError && err.code === "passkey.claimMismatch")
                return dispatch({ type: "note", note: { kind: "mismatch" } })
              if (platform.passkey.isCancelled(err) || platform.passkey.noCredential(err))
                return dispatch({ type: "note", note: { kind: "notOffered" } })
              if (!(err instanceof WalletError && isPasskeyRefusal(err.code))) throw err
              actionFailed(io.fire, "pending_retry", err)
              return dispatch({
                type: "pendingRefusal",
                refusal: { code: err.code, data: err.data, cause: err },
              })
            }
          }
          // An issued address may be paid already: resume it, never replace it for a new quote.
          await forcedTick(rec)
        } finally {
          dispatch({ type: "retrying", on: false })
          dispatch({ type: "busyStage" })
        }
      },
      "pending_retry",
      "registration:deposit",
    )
  }

  /** Claims the stashed link into this reservation. `account` signs before the session has one. */
  const consumeStashedPaylink = async (
    fragment: string,
    account: SponsoredPaylinkDeps["account"] | undefined,
  ) => {
    const kit = latest().paylinkKit
    const signer = account ?? (session.account && valueOf(session.account))
    if (!kit || !signer) throw new WalletError("wallet.notReady")
    const paying: SponsoredPaylinkDeps = { ...kit, account: signer, session }
    // Home offers no prompt for a link this claim is spending, and starts no claim of its own, even
    // once the wizard has gone.
    claims.start(fragment)
    try {
      await io.viewLink({ ...paying, ...(await chainOf(session)) }, fragment)
      await io.claimLink(paying, fragment, undefined, { fundRegistration: true })
    } catch (err) {
      // The node has the batch: offering the link again would spend it twice.
      if (err instanceof TxInFlightError) clearClaimStash(platform.storage.tabStash, fragment)
      throw err
    } finally {
      claims.end(fragment)
    }
    clearClaimStash(platform.storage.tabStash, fragment)
  }

  /** Resolves once no claim of `fragment` runs, or `signal` aborts. */
  const claimEnded = (fragment: string, signal: AbortSignal) =>
    new Promise<void>((resolve) => {
      const done = () => {
        if (!signal.aborted && claims.state.get().running.has(fragment)) return
        stop()
        signal.removeEventListener("abort", done)
        resolve()
      }
      const stop = claims.state.subscribe(done)
      signal.addEventListener("abort", done)
      done()
    })

  /** Enters once the link's claim is sent or lands; a later failure is the bell's to report. */
  const enterPastClaim = (tag: string) => {
    if (s().claimLeft) return
    dispatch({ type: "claimLeft", left: true })
    return enter(tag, true)
  }

  /** Pays the reservation with the stashed link instead of an L1 send. */
  const settlePendingPaylink = () => {
    const rec = record()
    if (!rec || rec.phase !== "awaiting_deposit" || paylinkSettling) return
    // Decided at the click, once the burns load.
    const burns = session.withdrawals.list.get()
    if (!burns.hydrated) return
    const terms = loadRegistrationTerms(session.registrations, rec.account, rec.tag)
    const ticket = io.ticketActivation(session, rec, terms, burns.records)
    if (!ticket) return
    if (ticket.state !== "ready")
      return dispatch({
        type: "note",
        note: { kind: "ticketHold", state: ticket.state, tag: rec.tag },
      })
    const fragment = ticket.stash.fragment
    const claimRunning = () => claims.state.get().running.has(fragment)
    paylinkSettling = true
    dispatch({ type: "claimLeft", left: false })
    return run(
      async () => {
        try {
          dispatch({ type: "note" })
          const signer = latest().paylinkKit && session.account && valueOf(session.account)
          const keyed = s().keys || (signer && !fromPaylink) || claimRunning()
          if (!keyed && !(await recoverKeys(rec, s().recovered))) return
          dispatch({ type: "busyStage", stage: "claiming" })
          await commitTicketSpeed(tapped)
          // Home's claim of this link runs: the screen shows it, as Home does, and starts none.
          if (claimRunning()) {
            const { signal } = op
            await claimEnded(fragment, signal)
            const after = io.ticketActivation(
              session,
              rec,
              terms,
              session.withdrawals.list.get().records,
            )
            if (signal.aborted || after?.state !== "submitted") {
              paylinkSettling = false
              return
            }
          } else {
            // Read again after the waits: Home's own claim may have sent the burn meanwhile.
            const now = io.ticketActivation(
              session,
              rec,
              terms,
              session.withdrawals.list.get().records,
            )?.state
            if (now === "ready") await consumeStashedPaylink(fragment, s().keys?.account)
            else if (now !== "submitted") {
              paylinkSettling = false
              return
            }
          }
          await enterPastClaim(rec.tag)
        } catch (err) {
          paylinkSettling = false
          if (isGateCancelled(err)) return
          // Handed off, so the bell reports it; a queued signup still here can claim again.
          if (s().claimLeft) return dispatch({ type: "claimLeft", left: false })
          throw err
        } finally {
          dispatch({ type: "busyStage" })
        }
      },
      "paylink_settle",
      "paylink:claim",
    )
  }

  /** A lapsed quote: a name now someone else's is lost, else the retry re-signs it. */
  const refreshExpiredQuote = async () => {
    const rec = record()
    if (!rec || s().retrying) return
    await run(
      async () => {
        dispatch({ type: "note" })
        dispatch({ type: "busyStage", stage: "checking" })
        if ((await io.getClaimStatus(session.page, rec.tag)) === "claimed")
          await closeRegistration(session, rec, { type: "closed", outcome: "taken" })
        else await session.registrations.apply(rec.sipaAddress, { type: "broadcastReset" })
      },
      "reregister_check",
      "registration:deposit",
    )
    if (record()?.broadcast === false) return retryClaim()
  }

  /** A forced detection tick: no sign half, it settles what the chain and bundler know. */
  const checkPendingStatus = () => {
    const rec = record()
    if (!rec) return
    return run(
      async () => {
        const detection = await front.detectionDeps(session)
        await bestEffort(
          "unknown",
          runDetectionTick(detection, {
            force: true,
            expectedRecord: { account: rec.account, nameHash: rec.nameHash },
          }),
        )
        dispatch({ type: "checkedAt", at: session.page.now() })
      },
      "check_pending",
      "registration:deposit",
    )
  }

  /** The deposit sheet's refund restart and earned-price replacement claim with recovered keys. */
  const replaceWith = async (
    keys: OnboardingKeys,
    replacing: Parameters<typeof claimAndApply>[2],
  ) => {
    handOff(keys)
    dispatch({ type: "keys", keys, address: keys.account.getAddress().toString(), recovered: true })
    await claimAndApply(keys, undefined, replacing)
  }
  const restartAfterRefund = async (keys: OnboardingKeys) => {
    const rec = record()
    if (rec) await replaceWith(keys, { refunded: rec })
  }
  /**
   * The old address's broadcast in flight may take the rail, which decides how the replacement
   * registers: it is waited out for a bounded time, and one still undecided stops the replacement.
   */
  const replaceAtEarnedPrice = async (keys: OnboardingKeys) => {
    const rec = record()
    if (!rec) return
    const { view } = session.sipaDeposits
    const inFlight = () => {
      const job = broadcastJob(view.get().records, rec.sipaAddress)
      return job?.state === "proving" || job?.state === "sent" ? job : undefined
    }
    const owed = inFlight()
    if (owed)
      await bestEffort(
        "timeout",
        within(broadcastSettled(view, owed.address), "replace", { ms: REPLACE_SETTLE_MS }),
      )
    return session.page.prover.runUserFlow(async () => {
      if (inFlight()) throw new WalletError("registration.replaceWaiting")
      const current = latestRegistration(loadedRegistrations(session.registrations), rec.account)
      if (!current) return
      await session.registrationRecovery.assertUnfunded(current)
      try {
        await replaceWith(keys, { replaced: current })
      } catch (err) {
        if (!isNameTaken(err)) throw err
        await closeRegistration(session, current, { type: "closed", outcome: "taken" })
      }
    })
  }

  /** "Enter later" on the pending step: the identity is saved from the keys or the record. */
  const enterDepositLater = () => {
    const rec = record()
    if (!rec) return
    const { keys, handle } = s()
    return keys ? enter(handle, true) : enter(rec.tag, false)
  }

  /** Clears a ticket attempt a closed prompt left; false shows why it could not. */
  const restartTicketAttempt = async (attemptId: string): Promise<boolean> => {
    if (!ticketFragment) return true
    try {
      await restartTicketSignupAccount(
        session,
        config.rpId,
        linkIdentity(ticketFragment),
        attemptId,
      )
      dispatch({ type: "ticketAttempt", attempt: null })
      return true
    } catch (err) {
      // An unreadable attempt keeps the saved one, and the restart error shows.
      const attempt = bestEffortSync("unknown", readTicketAttempt, s().ticketAttempt)
      fastRefusals = 0
      dispatch({ type: "ticketAttempt", attempt, error: err })
      return false
    }
  }

  /** Terms accepted: the passkey is created right away, then the claim, then the address. */
  const leaveTerms = (wantsDeposit: boolean) => {
    if (latest().ticketHeld || inAppHold()) return
    dispatch({ type: "to", step: "create" })
    if (mock) return
    io.fire("registration_terms_accepted", { deposit_intent: wantsDeposit })
    void createAccountStep()
  }

  const continueSignup = async () => {
    if (latest().ticketHeld) return
    const { ticketAttempt } = s()
    const shown = op
    if (
      isTicketSignupCreating(ticketAttempt) &&
      (!(await restartTicketAttempt(ticketAttempt.attemptId)) ||
        shown !== op ||
        shown.signal.aborted)
    )
      return
    unheld = undefined
    leaveTerms(!fromPaylink)
  }

  /** What the pending step does when its record moves: once per exit. */
  let exited: string | undefined
  /** The record the pending step sent to Home's deposit sheet. */
  let deposited: string | undefined
  let left: string | undefined
  let woken: string | undefined
  /** The stores of the session commands now run under: a hand-off can open another. */
  let watching: { session: SignupSession; stop(): void } | undefined
  const watch = () => {
    if (watching?.session === session) return
    watching?.stop()
    const stores = [
      session.registrations.view,
      session.sipaDeposits.view,
      session.identity,
      session.device,
      session.owedRegistration,
    ]
    const stops = stores.map((store) => store.subscribe(react))
    watching = { session, stop: () => stops.forEach((stop) => stop()) }
  }
  const react = () => {
    watch()
    const { step, keys, recovered, entryFailed } = s()
    const rec = record()
    if (rec && rec.account !== s().oxideAccount)
      dispatch({ type: "followed", account: rec.account })
    if (step !== "pending" || !rec || mock || entryFailed) return
    // An owed record that needs no check is the deposit screen's: Home opens its sheet. A restarted
    // signup stops at its backup step first, so only the claim it makes hands it over.
    const entered = session.identity.get().value !== null
    const held = restarted && s().freshClaim === undefined
    if (!fromPaylink && !held && selectDepositEntry(session.owedRegistration.get(), rec, entered)) {
      if (deposited === rec.sipaAddress) return
      deposited = rec.sipaAddress
      markAttempts("superseded")
      latest().gate.dismiss()
      const { keys, handle } = s()
      void (keys ? enter(handle, true, true) : enter(rec.tag, false, true))
      return
    }
    // A record that moved on needs no ceremony: a retry past its prompt still finishes.
    if (rec.phase !== "awaiting_deposit" && left !== rec.sipaAddress) {
      left = rec.sipaAddress
      markAttempts("superseded")
      latest().gate.dismiss()
    }
    const identity = session.identity.get()
    const device = session.device.get()
    const exit = selectPendingExit({
      record: rec,
      identityTag: identity.value?.handle,
      entered: !!platform.session.enteredIdentity(identity, device.passkeyMap, config.rpId),
      admitted: hasDepositAdmission(front.admissionRules, session.sipaDeposits, rec),
      refunded: rec.replaced?.refunded === true,
      keysHeld: !!keys && !recovered,
      signedIn: device.storageId === session.namespace.id && device.msk !== null,
      recoveryVisit,
      entryFailed,
    })
    const key = `${exit}:${rec.sipaAddress}:${rec.phase}`
    // The session task saves the identity a settled record names; the step waits for it.
    if (exit === "stay" && (rec.phase === "funded" || rec.phase === "confirmed") && woken !== key) {
      woken = key
      void session.wake(session.tasks.registrationIdentity)
    }
    if (exit === "stay" || exited === key) return
    exited = key
    if (exit === "restart") signOutTo(rec.tag)
    else if (exit === "failed") {
      markAttempts("superseded")
      steerToInvite({ kind: "failed" })
    } else if (exit === "enter") void enter(s().handle, true)
    else if (exit === "wallet") enterWallet()
    else if (exit === "held") go("/enter")
    else go(`/enter?handle=${encodeURIComponent(rec.tag)}`)
  }

  return {
    state: state.readonly,
    tagField: tagInput.field,
    typeTag: (raw: string) => {
      typed.set(raw.replace(/^@/, "").toLowerCase())
      dispatch({ type: "typed" })
    },
    fromPaylink,
    freshStart,
    returning:
      freshStart &&
      platform.identityMap.hasOpeningBreadcrumb(session.device.get().passkeyMap, config.rpId),
    leftoverTag: fromPaylink
      ? undefined
      : latestOpenRegistration(loadedRegistrations(session.registrations))?.tag,
    openRecord,
    mock,
    resuming,
    restarted,
    boundGrantOwner: () => resuming && latest().boundGrantOwner === latest().routeHandle,
    sweepAttempt,
    record,
    expectedEarned,
    start(signal: AbortSignal) {
      startedAt = session.page.now()
      signal.addEventListener("abort", () => {
        // Leaving ends whatever was running, so nothing commits for a screen that is gone.
        op.abort()
        invite.abort()
        draw.abort()
        latest().gate.cancel()
        markAttempts("unmounted")
        stopState()
        watching?.stop()
      })
      const stopState = state.subscribe(react)
      watching = undefined
      react()
      tagInput.start(signal)
      signal.addEventListener("abort", state.subscribe(reseedTag))
      // One start per tab; a ticket signup's is the link page's to report.
      if (!fromPaylink && platform.telemetry.firstInTab("onboarding_started")) {
        io.landing("signup")
        io.fireOnboarding("onboarding_started", { entry: entryCohort })
      }
      // A route grant keeps the link here; its check scopes it, or drops it as spent.
      const grant = routeHandle && signup.grantToken(routeHandle)
      if (
        grant &&
        routeHandle &&
        !mock &&
        !inputs.embedded &&
        !openRecord &&
        !recoveryVisit &&
        !resuming &&
        !session.identity.get().value
      ) {
        void bestEffort(
          "unknown",
          io.grantIsCurrent(session.page, routeHandle, grant).then((current) => {
            if (signal.aborted) return
            if (current) signup.scopeGrant(routeHandle, grant)
            else signup.clearGrant(routeHandle, grant)
          }),
        )
      }
      // A restarted signup picks its passkey back up from the sign-in that sent it here, once.
      if (restarted && !mock)
        void Promise.resolve().then(() => {
          if (!signal.aborted) createChosenAccount()
        })
      // The tap taken before boot runs once: a start StrictMode discards never takes it.
      if (startedBeforeBoot)
        void Promise.resolve().then(() => {
          if (!signal.aborted && session.page.preBoot.takeCreate()) void createDrawnWallet()
        })
      // A link to the own-tag sheet opens it over the landing, once, on the link's tag when the
      // field would take it. The visitor still taps Continue.
      if (freshStart)
        void Promise.resolve().then(() => {
          const tap = signal.aborted ? undefined : session.page.preBoot.takeOwnTag()
          if (!tap) return
          const tag = tap.tag === undefined ? null : normalizeTag(tap.tag)
          if (tag) signup.setTagDraft(tag)
          dispatch({ type: "picking", open: true })
        })
      // A link to "Create Account" goes on to the drawn tag's passkey sheet, once. A phone has no
      // sheet before the browser's prompt, which needs the visitor's own tap, so it stays on Home.
      if (draftTag && !mock)
        void Promise.resolve().then(() => {
          if (signal.aborted || !session.page.preBoot.takePasskey()) return
          if (platform.passkey.onPhone()) return
          if (!s().chosenTag) keepDrawnTag()
          createChosenAccount()
        })
      // The tag and welcome steps warm what the claim after the passkey needs.
      const { step } = s()
      if (fromPaylink && ticketFragment && !mock && (step === "tag" || step === "terms")) {
        const warm = async () => {
          const chain = {
            wallet: await session.wallet.ready(signal),

            contractService: await session.contractService.ready(signal),
          }
          if (!peekTicketSignup(platform.storage.tabStash)?.paid)
            prewarmGoldenTicket(session.page.preparedTicket, chain, ticketFragment)
          await session.page.chain.oxideEnv.read()
        }
        void bestEffort("unknown", warm())
      }
      // A tag drawn before a link was stashed gives way to the link's signup.
      if (draftTag && !mock) {
        const yielded = async () => {
          await session.wallet.ready(signal)

          await session.contractService.ready(signal)
          const linked = await stashedLinkOpen()
          if (signal.aborted || !linked) return
          toLinkSignup(linked)
          choose(undefined)
          signup.setDrawnOffer(undefined)
        }
        void bestEffort("unknown", yielded())
      }
    },
    logIn,
    unlockAccess: onTap(unlockAccess),
    cancelUnlock,
    createDrawnWallet,
    rerollDrawnTag,
    keepDrawnTag,
    createChosenAccount: onTap(createChosenAccount),
    /** Home's deposit step: the claim runs under the passkey the account has, then the deposit. */
    activateAccount: onTap(() => {
      fundNext = true
      backupNext = false
      createChosenAccount()
    }),
    /** Home's backup button: the picker, over keys taken from the session's passkey if need be. */
    backupFromHome: onTap(() => {
      const backup = front.signupBackup
      if (!backup) return
      backupNext = true
      if (!s().keys && !made) return createChosenAccount()
      op = restart(op)
      showPasskey(backup)
    }),
    pickOwnTag,
    /** The own-tag sheet's Continue: the pick, then the passkey sheet under it. */
    /** The pick and the step after it land in one render, so the tag sheet slides into the next. */
    chooseOwnTag: async (name: string) => {
      const picked = pickOwnTag(name)
      draw = restart(draw)
      const held = inAppHold()
      dispatch({ type: "to", step: held ? "terms" : "create" })
      await picked
      if (!held) void createAccountStep()
    },
    picking: (open: boolean) => dispatch({ type: "picking", open }),
    claimTagStep: onTap(claimTagStep),
    cancelModalOp,
    /** The X while the passkey runs: stops it as Cancel does, and leaves the sheet too. */
    closeBusySheet(gateOpen: boolean) {
      cancelModalOp(gateOpen)
      steerToInvite()
    },
    closeToInvite,
    /** Back from the terms sheet: the chosen tag goes with it. */
    backFromTerms() {
      closeToInvite()
      choose(undefined)
    },
    /** Home's back: the drawn tag goes, and WalletEntryGate sends a visitor to the landing. */
    dropDraft() {
      if (made) void dropAccount()
      choose(undefined)
      signup.setDrawnOffer(undefined)
    },
    intoWallet,
    /** The passkey-ready card's main path: claim with the passkeys the account has now. */
    readyContinue: onTap(() => {
      fundNext = true
      if (made) return createChosenAccount()
      dispatch({ type: "to", step: "create" })
      void claimTagStep()
    }),
    /** The passkey-ready card's back: the held passkey is given up and another is made. */
    backFromReady: onTap(() => {
      if (!made) return
      // Straight to the creation sheet, so the frame stays up and the step slides back.
      void dropAccount("create").then(createChosenAccount)
    }),
    pickBackup: onTap(toBackup),
    /** A refused backup's way on: a laptop's picker again; a phone's Add, which opened its prompt. */
    backFromBackupRefusal: () =>
      dispatch(
        platform.passkey.onLaptop() ? { type: "backupPick" } : { type: "to", step: "ready" },
      ),
    backFromBackup: () => dispatch({ type: "to", step: "ready" }),
    addBackup: onTap((choice?: BackupAddChoice) => void addBackup(choice)),
    useExistingBackup: onTap(() => void useExistingBackup()),
    enterGo: go,
    retryClaim: onTap(retryClaim),
    settlePendingPaylink: onTap(settlePendingPaylink),
    refreshExpiredQuote,
    checkPendingStatus,
    reading: (on: boolean) => dispatch({ type: "reading", on }),
    retryEntry: () => void failedEntry?.(),
    restartAfterRefund: onTap(restartAfterRefund),
    replaceAtEarnedPrice: onTap(replaceAtEarnedPrice),
    enterDepositLater,
    enterPastClaim,
    logOut: () => signOutTo(),
    backToSheet: onTap(backToSheet),
    /**
     * A refusal card's one way on: a laptop's picker again. A phone has no picker, so it goes back
     * to the button its prompt opened from: Home's for a draft, else the terms sheet's.
     */
    backFromRefusal: onTap((openOn?: P["choice"]) => {
      if (platform.passkey.onLaptop()) return void backToSheet(openOn)
      if (draftTag) return closeToInvite()
      dispatch({ type: "to", step: "terms" })
    }),
    continueSignup: onTap(continueSignup),
    leaveTerms: onTap(leaveTerms),
    /** The ticket signup's own sheet took the tap: its pick and warning start the creation. */
    chooseOnSheet: onTap((choice: P["choice"], supported: readonly string[], warning?: string) => {
      unheld = { choice, supported }
      dispatch({ type: "warning", warning })
      leaveTerms(false)
    }),
    warn: (warning?: string) => dispatch({ type: "warning", warning }),
    /** The pending step's gate cancel: the running retry stops at its prompt. */
    cancelPendingGate() {
      markAttempts("userCancelled", true)
      fastRefusals = 0
      latest().gate.cancel()
    },
  }
}
