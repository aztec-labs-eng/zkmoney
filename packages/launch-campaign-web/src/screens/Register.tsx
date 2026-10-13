import { useEffect, useRef, useState } from "react"
import {
  PHONE_STEPS_COPY,
  type PasskeyAttemptHandle,
  type PasskeyHint as WebAuthnHint,
  PhoneUnreachableError,
  currentDevicePosture,
  currentInAppUpFront,
  currentPhoneReach,
  isExtensionPasskeyError,
  isPasskeyPolicyError,
  isUnsupportedAlgorithmError,
  mayStartLaptopCeremony,
  passkeyWritten,
  requestHeldMs,
} from "@obsidion/passkey-web"
import iconUserSearch from "../assets/icon-user-search.svg"
import { GlassPill, GradientButton } from "../components/Chrome"
import { InAppBrowserNotice } from "../components/InAppBrowserNotice"
import { IosFloorNotice } from "../components/IosFloorNotice"
import { Modal, Spinner } from "../components/Modal"
import {
  FOLLOW_UP_CLOSED_REFUSAL,
  INSTANT_CLOSE_REFUSAL,
  PasskeyRefusal,
  type RefusalState,
  UNSUPPORTED_ALGORITHM_REFUSAL,
  phoneFixes,
} from "../components/PasskeyRefusal"
import { LeftoverPasskeyLine } from "../components/LeftoverPasskeyLine"
import { PhoneHelp } from "../components/PhoneHelp"
import { PhoneLink } from "../components/PhoneLink"
import { PasskeyWarn, PhoneSteps } from "../components/PhoneSteps"
import { ReportErrorLink } from "../components/ReportError"
import { currentPhoneLinkUrl } from "../lib/browserEscapeUrl"
import { pingOncePerVisit, type PhoneHelpControl } from "../lib/metrics"
import { passkeyTelemetry } from "../lib/passkeyTelemetry"
import { type PhoneHelpCard, phoneHelpShown, phoneHelpTapped } from "../lib/phoneHelpPings"
import { beginReserveAttempt, type ReserveAttempt } from "../lib/reserveAttempts"
import { checkNameAvailability, type NameAvailability } from "../registration/accountServiceClient"
import {
  completeReservation,
  reserveName,
  selectCampaignIdentity,
  type IdentityEntry,
  type ReserveOutcome,
} from "../registration/campaignAccount"
import { toWaitlistUser } from "../auth"
import { ensDomain, rememberReservation } from "../registration/handoff"
import { openWalletSignIn } from "../registration/walletHandoff"
import { devRefusalParam, tagForHandle, type WaitlistUser } from "../mocks"
import { useApp } from "../state/app"
import { bareTagError, isBareTag } from "../tagShape"

type PhoneReach = Awaited<ReturnType<typeof currentPhoneReach>>

type Entry = {
  entry: IdentityEntry
  handle: string
  passkey: PasskeyAttemptHandle
  /** A laptop sign-up's phone check, once it let the ceremony start. */
  reach?: PhoneReach
}

/** What one ceremony run's own requests showed, for the card after a closed sheet. */
type RunFacts = {
  token: number
  hints?: readonly WebAuthnHint[]
  /** When the browser was first asked to create a passkey; a re-issue keeps it. */
  createIssuedAt?: number
  /** A passkey came back, so a later close is the follow-up prompt's. */
  created: boolean
}

/** A request open this long before it closed reads as a try that did not finish. */
const TRIED_MS = 10_000

type PhoneHelpStep = { id: "phoneHelp"; card: PhoneHelpCard }
type RefusedStep = { id: "refused"; reason: RefusalState; cause?: unknown; leftover?: boolean }

type Step =
  | { id: "pick" }
  | { id: "phoneSteps"; reach: PhoneReach; handle: string; keyFirst?: boolean }
  | PhoneHelpStep
  /** `from` is the card that offered the link, and where Back returns. */
  | { id: "phoneLink"; from: PhoneHelpStep | RefusedStep; url: string }
  | { id: "busy"; label: string; cancellable?: boolean }
  | { id: "taken"; handle: string }
  | { id: "blocked"; handle: string }
  | { id: "retry"; handle: string }
  | RefusedStep
  | { id: "error"; message?: string; cause?: unknown; leftover?: boolean }

function normalizeHandle(raw: string): string {
  return raw.trim().toLowerCase().replace(/^@/, "")
}

/** Pause after the last keystroke before the availability check fires. */
const AVAILABILITY_DEBOUNCE_MS = 400

/** Faster than a person can close a passkey sheet. */
const INSTANT_CLOSE_MS = 1_000

type LiveAvailability = { handle: string; status: NameAvailability }

/**
 * Availability of the typed name once typing pauses, so the field can show a tick before the
 * user commits. A result is only reported for the handle it was asked about; `checking` covers
 * the debounce wait and the request. Resolves to null until a well-formed name has settled.
 */
function useLiveAvailability(handle: string, valid: boolean) {
  const [result, setResult] = useState<LiveAvailability | null>(null)
  const [checking, setChecking] = useState(false)
  useEffect(() => {
    if (!valid) {
      setChecking(false)
      return
    }
    const normalized = normalizeHandle(handle)
    let cancelled = false
    setChecking(true)
    const timer = setTimeout(async () => {
      const status = await checkNameAvailability(normalized)
      if (cancelled) return
      // First settled verdict of the visit; "unknown" (check unshipped/unreachable) is no verdict.
      if (status === "available") pingOncePerVisit("campaign_name_checked", { status: "available" })
      else if (status === "reserved") pingOncePerVisit("campaign_name_checked", { status: "taken" })
      else if (status === "blocked")
        pingOncePerVisit("campaign_name_checked", { status: "blocked" })
      setResult({ handle: normalized, status })
      setChecking(false)
    }, AVAILABILITY_DEBOUNCE_MS)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [handle, valid])
  const current = valid && result?.handle === normalizeHandle(handle) ? result.status : null
  return { status: checking ? null : current, checking }
}

/**
 * Pick a name, reserve it through the claim server, and hand off to the wallet
 * (registration-fee.md Campaign). Reserving runs the wallet's passkey rules from
 * `@obsidion/passkey-web` (src/registration/campaignAccount.ts): a laptop sign-up is walked through
 * the phone steps and the picked route rides into the ceremony; a sign-in runs at once and names no
 * route. Every policy refusal is shown on the campaign's refusal screen.
 */
export function Register({ onClose }: { onClose: () => void }) {
  const { join } = useApp()
  const [handle, setHandle] = useState("")
  const [step, setStep] = useState<Step>(() =>
    devRefusalParam
      ? { id: "refused", reason: { name: devRefusalParam, message: "" } }
      : { id: "pick" },
  )
  // An app's built-in browser is told before any request.
  const [inApp] = useState(currentInAppUpFront)

  /** The entry in flight: what a retry re-runs, and the passkey attempt it reports as. */
  const attempt = useRef<Entry | null>(null)
  /** The reservation attempt the funnel pings report as. */
  const report = useRef<ReserveAttempt | null>(null)
  /** Bumped to drop a probe whose result arrives after a cancel. */
  const probeToken = useRef(0)
  /** Bumped per ceremony run, so a run that settles after another started shows no card. */
  const runToken = useRef(0)
  const mounted = useRef(true)
  /** Ends with the screen, and any passkey request still open with it. */
  const leaving = useRef<AbortController | undefined>(undefined)
  /** What "Try again" re-runs, set by whichever stage failed. */
  const resume = useRef<() => void>(() => {})
  useEffect(() => {
    mounted.current = true
    const scope = new AbortController()
    leaving.current = scope
    return () => {
      mounted.current = false
      attempt.current?.passkey.unmounted()
      scope.abort()
    }
  }, [])

  const validFormat = isBareTag(handle)
  const live = useLiveAvailability(handle, validFormat)
  const liveTaken = live.status === "reserved" || live.status === "blocked"

  /** Try again after a reserve failure: a new attempt that reserves without another ceremony. */
  const retryReserve = () => {
    report.current = beginReserveAttempt()
    void runReserve()
  }

  const signIn = () => openWalletSignIn("name_sheet")

  const fallbackUser = (finalHandle: string): WaitlistUser => ({
    handle: finalHandle,
    tag: tagForHandle(finalHandle),
    avatarUrl: new URL("../assets/avatar-goose.png", import.meta.url).href,
    inviteCountGeneral: 0,
    inviteCountShareOnX: 0,
    // A name just reserved has earned nothing yet; the next session read settles it.
    tagEarned: false,
  })

  /**
   * The card after a laptop sign-up's sheet closed before this computer received a passkey: on the
   * phone route, or on the key route where the check found no route to a phone. Nothing for a close
   * before any request, after a passkey came back, or from a run that no longer owns the screen.
   */
  const helpCardFor = (run: RunFacts): PhoneHelpCard | undefined => {
    const a = attempt.current
    if (!mounted.current || run.token !== runToken.current) return undefined
    if (!a || a.entry !== "create" || currentDevicePosture() !== "laptop") return undefined
    if (run.createIssuedAt === undefined || run.created) return undefined
    const phone = run.hints?.includes("hybrid") === true
    if (!phone && a.reach !== "no-hybrid") return undefined
    return {
      sheet_open: performance.now() - run.createIssuedAt < TRIED_MS ? "under_10s" : "10s_plus",
      sheet_route: phone ? "phone_qr" : "security_key",
    }
  }

  /**
   * A dismissed sheet surfaces as NotAllowedError: return to the name entry, quietly. On a phone,
   * one that came back too fast to be a person's dismissal gets a card, since no sheet was shown.
   * A laptop sign-up may get the help card. A dismissed follow-up prompt gets a card either way:
   * the first prompt saved a passkey.
   */
  const onCeremonyError = (err: unknown, r: ReserveAttempt | null, run?: RunFacts) => {
    const { name, message } = (err ?? {}) as { name?: string; message?: string }
    resume.current = () => void beginEntry(attempt.current!.entry)
    const leftover = passkeyWritten(err)
    if (name === "NotAllowedError") {
      r?.failed("passkey_cancelled")
      if (leftover) {
        setStep({
          id: "refused",
          reason: { name: FOLLOW_UP_CLOSED_REFUSAL, message: message ?? "" },
          cause: err,
          leftover,
        })
        return
      }
      const heldMs = requestHeldMs(err)
      if (currentDevicePosture() === "phone" && heldMs !== undefined && heldMs < INSTANT_CLOSE_MS) {
        setStep({
          id: "refused",
          reason: { name: INSTANT_CLOSE_REFUSAL, message: message ?? "" },
          cause: err,
          leftover,
        })
        return
      }
      const card = run && helpCardFor(run)
      if (card) {
        phoneHelpShown(card)
        setStep({ id: "phoneHelp", card })
        return
      }
      setStep({ id: "pick" })
      return
    }
    if (isPasskeyPolicyError(err)) {
      r?.failed("passkey_refused")
      setStep({ id: "refused", reason: err, leftover })
      return
    }
    if (isUnsupportedAlgorithmError(err)) {
      r?.failed("passkey_refused")
      setStep({
        id: "refused",
        reason: { name: UNSUPPORTED_ALGORITHM_REFUSAL, message: "" },
        cause: err,
        leftover,
      })
      return
    }
    r?.failed("retry")
    if (isExtensionPasskeyError(err)) {
      setStep({
        id: "refused",
        reason: { name: "ExtensionError", message: "" },
        cause: err,
        leftover,
      })
      return
    }
    if (name === "NotSupportedError") {
      setStep({ id: "refused", reason: { name, message: message ?? "" }, cause: err, leftover })
      return
    }
    setStep({
      id: "error",
      message: err instanceof Error ? err.message : undefined,
      cause: err,
      leftover,
    })
  }

  const runComplete = async () => {
    const a = attempt.current
    const r = report.current
    if (!a) return
    setStep({ id: "busy", label: `Reserving @${a.handle}…` })
    try {
      const user = toWaitlistUser(await completeReservation(a.handle)) ?? fallbackUser(a.handle)
      join(user)
    } catch (err) {
      r?.completionFailed()
      resume.current = () => void runComplete()
      setStep({ id: "error", message: err instanceof Error ? err.message : undefined, cause: err })
    }
  }

  const runReserve = async () => {
    const a = attempt.current
    const r = report.current
    if (!a) return
    setStep({ id: "busy", label: `Reserving @${a.handle}…` })
    let outcome: ReserveOutcome
    try {
      outcome = await reserveName(a.handle, ensDomain())
    } catch (err) {
      r?.failed("retry")
      resume.current = retryReserve
      setStep({ id: "error", message: err instanceof Error ? err.message : undefined, cause: err })
      return
    }
    if (outcome.kind === "taken") {
      r?.failed("taken")
      setStep({ id: "taken", handle: a.handle })
      return
    }
    if (outcome.kind === "blocked") {
      r?.failed("blocked")
      setStep({ id: "blocked", handle: a.handle })
      return
    }
    if (outcome.kind === "retry") {
      r?.failed("retry")
      resume.current = retryReserve
      setStep({ id: "retry", handle: a.handle })
      return
    }
    const free = outcome.claim.terms?.reduced === true
    const holdEndsAt = Number(outcome.claim.hold.deadline) * 1000
    rememberReservation({
      handle: a.handle,
      reservedAt: Date.now(),
      holdEndsAt: Number.isFinite(holdEndsAt) && holdEndsAt > 0 ? holdEndsAt : undefined,
    })
    r?.reserved(free)
    await runComplete()
  }

  /**
   * Runs the ceremony `attempt` names, then reserves; a policy refusal or a cancel is caught. A
   * laptop sign-up rides the route picked on the steps sheet. A sign-in sends none: the browser's
   * own chooser decides, a password manager's extension among its answers.
   */
  const runSelectAndReserve = async (laptopHints?: readonly WebAuthnHint[]) => {
    const a = attempt.current
    const r = report.current
    if (!a) return
    setStep({
      id: "busy",
      label: a.entry === "create" ? "Creating account..." : "Signing in with your passkey…",
    })
    r?.started()
    const run: RunFacts = { token: ++runToken.current, hints: laptopHints, created: false }
    try {
      await a.passkey.run(
        (own) =>
          selectCampaignIdentity(a.entry, a.handle, laptopHints, own, leaving.current?.signal),
        undefined,
        (signal) => {
          if (signal.kind !== "create") return
          if (signal.phase === "issued") run.createIssuedAt ??= performance.now()
          else run.created = true
        },
      )
    } catch (err) {
      // The screen is gone and its request ended with it: nothing failed.
      if (!mounted.current) return
      onCeremonyError(err, r, run)
      return
    }
    await runReserve()
  }

  /** A help card's retry: a new reservation attempt that opens the browser's sheet on `hints`. */
  const retryFromCard = (
    card: PhoneHelpCard,
    control: PhoneHelpControl,
    hints: readonly WebAuthnHint[],
  ) => {
    phoneHelpTapped(card, control)
    report.current = beginReserveAttempt()
    void runSelectAndReserve(hints)
  }

  /**
   * The help card's key link after a closed QR prompt: this person has not read what a key means,
   * so the sheet reopens on its key variant and that variant's button runs the ceremony. After a
   * closed key prompt the card's retry runs it at once: that person read the key variant already.
   */
  const keyFromCard = (card: PhoneHelpCard) => {
    if (card.sheet_route !== "phone_qr") {
      retryFromCard(card, "security_key", ["security-key"])
      return
    }
    const a = attempt.current
    if (!a) return
    phoneHelpTapped(card, "security_key")
    // A fresh passkey attempt, as `beginEntry` starts one before its sheet: the closed prompt ended
    // the last, and a sheet closed with nothing picked reports as a cancel on the current one.
    const passkey = passkeyTelemetry.begin({ ceremony: "create" })
    if (a.reach) passkey.notePhoneReach(a.reach)
    attempt.current = { ...a, passkey }
    report.current = beginReserveAttempt()
    setStep({ id: "phoneSteps", reach: a.reach ?? "unknown", handle: a.handle, keyFirst: true })
  }

  /**
   * Every entry click starts here, and starts a reservation attempt. A laptop sign-up probes the
   * browser for a phone route and shows the steps; the ceremony runs only on a route click. A
   * phone, or a sign-in, runs it at once. A probe that resolves after a cancel, or on an unmounted
   * screen, is dropped.
   */
  const beginEntry = async (entry: IdentityEntry) => {
    if (!validFormat) return
    attempt.current?.passkey.superseded()
    const passkey = passkeyTelemetry.begin({ ceremony: entry === "create" ? "create" : "sign_in" })
    attempt.current = { entry, handle: normalizeHandle(handle), passkey }
    const r = beginReserveAttempt()
    report.current = r
    if (entry !== "create" || currentDevicePosture() !== "laptop") {
      await runSelectAndReserve()
      return
    }
    const token = ++probeToken.current
    setStep({ id: "busy", label: "Checking your phone…", cancellable: true })
    let reach: PhoneReach
    try {
      reach = await currentPhoneReach("laptop")
    } catch {
      reach = "unknown"
    }
    if (!mounted.current || probeToken.current !== token) return
    if (!mayStartLaptopCeremony(reach)) {
      passkey.end({ outcome: "refused", reason: "phone_unreachable" })
      r.failed("passkey_phone_unreachable")
      const err = new PhoneUnreachableError()
      resume.current = () => void beginEntry(entry)
      setStep({ id: "refused", reason: { name: err.name, message: err.message } })
      return
    }
    passkey.notePhoneReach(reach)
    if (attempt.current) attempt.current.reach = reach
    setStep({ id: "phoneSteps", reach, handle: normalizeHandle(handle) })
  }

  /** The user backed out before any passkey request. */
  const cancelEntry = () => {
    attempt.current?.passkey.end({ outcome: "cancelled", reason: "in_app_cancel" })
    report.current?.failed("preflight_cancelled")
  }

  const cancelProbe = () => {
    probeToken.current++
    cancelEntry()
    setStep({ id: "pick" })
  }

  // The card takes every step, the `?refusal=` dev route's included: no request runs here.
  if (inApp) {
    return (
      <Modal className="lcw-sheet--result" onClose={onClose}>
        <InAppBrowserNotice mode={inApp} onBack={onClose} />
      </Modal>
    )
  }

  if (step.id === "busy") {
    return (
      <Modal onClose={step.cancellable ? cancelProbe : undefined}>
        <div className="lcw-signing">
          <Spinner />
          <p>{step.label}</p>
          {step.cancellable && (
            <button className="lcw-textlink" onClick={cancelProbe}>
              Cancel
            </button>
          )}
        </div>
      </Modal>
    )
  }

  if (step.id === "phoneSteps") {
    const back = () => {
      cancelEntry()
      setStep({ id: "pick" })
    }
    return (
      <Modal onClose={back}>
        <div className="lcw-sheet-form">
          <PhoneSteps
            reach={step.reach}
            keyFirst={step.keyFirst}
            onChoose={(hints) => void runSelectAndReserve(hints)}
          />
        </div>
      </Modal>
    )
  }

  if (step.id === "phoneHelp") {
    const { card } = step
    return (
      <Modal className="lcw-sheet--result" onClose={() => setStep({ id: "pick" })}>
        <PhoneHelp
          card={card}
          onTryAgain={() => retryFromCard(card, "try_again", ["hybrid"])}
          onSecurityKey={() => keyFromCard(card)}
          onPhoneLink={() => {
            phoneHelpTapped(card, "phone_link")
            setStep({ id: "phoneLink", from: step, url: currentPhoneLinkUrl() })
          }}
          onBack={() => setStep({ id: "pick" })}
        />
      </Modal>
    )
  }

  if (step.id === "phoneLink") {
    const { from } = step
    return (
      <Modal className="lcw-sheet--result" onClose={() => setStep({ id: "pick" })}>
        <PhoneLink
          url={step.url}
          // The tap counts are the help card's; a refusal's link sends none.
          onCopy={() => {
            if (from.id === "phoneHelp") phoneHelpTapped(from.card, "copy_link")
          }}
          onBack={() => setStep(from)}
        />
      </Modal>
    )
  }

  if (step.id === "refused") {
    // A laptop sign-up only: a sign-in's passkey already exists, on whichever device holds it.
    const phoneLink =
      attempt.current?.entry !== "passkey" &&
      currentDevicePosture() === "laptop" &&
      phoneFixes(step.reason)
    return (
      <Modal className="lcw-sheet--result" onClose={() => setStep({ id: "pick" })}>
        <PasskeyRefusal
          error={step.reason}
          cause={step.cause}
          leftover={step.leftover}
          onRetry={() => resume.current()}
          onBack={() => setStep({ id: "pick" })}
          onPhoneLink={
            phoneLink
              ? () => setStep({ id: "phoneLink", from: step, url: currentPhoneLinkUrl() })
              : undefined
          }
        />
      </Modal>
    )
  }

  if (step.id === "taken" || step.id === "blocked") {
    return (
      <Modal className="lcw-sheet--result">
        <div className="lcw-result">
          <svg width="48" height="48" viewBox="0 0 24 24" fill="#eed04e" aria-hidden>
            <path d="M12 2a10 10 0 1 1 0 20 10 10 0 0 1 0-20Zm-1 8v7h2v-7h-2Zm0-3v2h2V7h-2Z" />
          </svg>
          <h2>
            {step.id === "taken"
              ? `@${step.handle} is already reserved`
              : `@${step.handle} isn't available`}
          </h2>
          <p>Try a different name.</p>
          <GlassPill onClick={() => setStep({ id: "pick" })}>Try another name</GlassPill>
        </div>
      </Modal>
    )
  }

  if (step.id === "retry") {
    return (
      <Modal className="lcw-sheet--result">
        <div className="lcw-result">
          <Spinner size={32} />
          <h2>Give it a moment</h2>
          <p>Reserving @{step.handle} is taking longer than usual. Try again shortly.</p>
          <GradientButton onClick={() => resume.current()}>Try again</GradientButton>
          <GlassPill onClick={() => setStep({ id: "pick" })}>Back</GlassPill>
        </div>
      </Modal>
    )
  }

  if (step.id === "error") {
    return (
      <Modal className="lcw-sheet--result">
        <div className="lcw-result">
          <svg width="48" height="48" viewBox="0 0 24 24" fill="#fe708b" aria-hidden>
            <path d="M12 10.59 6.7 5.3 5.3 6.7l5.3 5.3-5.3 5.3 1.4 1.4 5.3-5.3 5.3 5.3 1.4-1.4-5.3-5.3 5.3-5.3-1.4-1.4-5.3 5.29Z" />
          </svg>
          <h2>Something went wrong</h2>
          <p>{step.message ?? "Couldn't reserve that name. Try again."}</p>
          {step.leftover && <LeftoverPasskeyLine />}
          <GradientButton onClick={() => resume.current()}>Try again</GradientButton>
          <GlassPill onClick={() => setStep({ id: "pick" })}>Back</GlassPill>
          <ReportErrorLink
            context="campaign:reserve"
            title="Reserve failed"
            error={step.cause ?? step.message ?? "reserve failed"}
          />
        </div>
      </Modal>
    )
  }

  return (
    <Modal onClose={onClose}>
      <div className="lcw-sheet-form">
        <span className="lcw-sheet-form__badge">
          <img src={iconUserSearch} alt="" width={32} height={32} />
        </span>
        <h2 className="lcw-sheet-form__title lcw-sheet-form__title--narrow">
          Choose your zk.money @tag
        </h2>
        <div className="lcw-field">
          <p className="lcw-field__label">Your tag</p>
          {/* Red marks invalid input only; a tag that exists is an info state, not an error. */}
          <div
            className={
              "lcw-field__input" +
              (handle && !validFormat ? " lcw-field__input--error" : "") +
              (live.status === "reserved" ? " lcw-field__input--info" : "") +
              (live.status === "blocked" ? " lcw-field__input--error" : "") +
              (live.status === "available" ? " lcw-field__input--ok" : "")
            }
          >
            {/* Neutral name + the per-manager opt-outs: password managers ignore autoComplete="off"
                alone, and a login-ish field name (username/email/handle) trips their heuristics. */}
            <input
              className="lcw-field__raw"
              placeholder="yourname"
              value={handle}
              autoFocus
              onChange={(e) => setHandle(e.target.value.toLowerCase())}
              spellCheck={false}
              maxLength={30}
              name="tag"
              autoComplete="off"
              data-1p-ignore="true"
              data-lpignore="true"
              data-form-type="other"
            />
            {validFormat && live.checking && <Spinner size={16} />}
            {live.status === "available" && (
              <span
                className="lcw-field__status lcw-field__status--ok"
                aria-label="Available"
                role="img"
              >
                <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden>
                  <path d="M9 16.2 4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4L9 16.2Z" />
                </svg>
              </span>
            )}
            {live.status === "reserved" && (
              <span
                className="lcw-field__status lcw-field__status--info"
                aria-label="Tag found"
                role="img"
              >
                <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden>
                  <path d="M12 2a10 10 0 1 1 0 20 10 10 0 0 1 0-20Zm1 9h-2v6h2v-6Zm0-4h-2v2h2V7Z" />
                </svg>
              </span>
            )}
            {live.status === "blocked" && (
              <span
                className="lcw-field__status lcw-field__status--taken"
                aria-label="Not available"
                role="img"
              >
                <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden>
                  <path d="M19 6.4 17.6 5 12 10.6 6.4 5 5 6.4l5.6 5.6L5 17.6 6.4 19l5.6-5.6 5.6 5.6 1.4-1.4-5.6-5.6L19 6.4Z" />
                </svg>
              </span>
            )}
            <span className="lcw-field__suffix">.zk.money</span>
          </div>
          {handle && !validFormat && <p className="lcw-field__error">{bareTagError(handle)}</p>}
          {live.status === "available" && <p className="lcw-field__ok">Tag available</p>}
          {live.status === "reserved" && (
            <p className="lcw-field__info">
              Tag found.{" "}
              {/* The tag's holder signs in at the wallet, where the account lives; the campaign
                  mints no session of its own. */}
              <button className="lcw-field__link" onClick={signIn}>
                Sign in
              </button>
            </p>
          )}
          {live.status === "blocked" && <p className="lcw-field__error">Tag not available</p>}
        </div>
        <IosFloorNotice />
        {/* A laptop reads this on its sheet; a phone has no sheet, so it reads it here. */}
        {currentDevicePosture() === "phone" && (
          <PasskeyWarn testId="passkey-loss-notice">
            <p>{PHONE_STEPS_COPY.loss.line}</p>
          </PasskeyWarn>
        )}
        <div className="lcw-sheet-form__actions">
          <GradientButton
            onClick={() => void beginEntry("create")}
            disabled={!validFormat || liveTaken}
          >
            Continue
          </GradientButton>
          <p className="lcw-sheet-form__alt">
            Already have an account?{" "}
            <button className="lcw-textlink" onClick={signIn}>
              Sign in
            </button>
          </p>
        </div>
      </div>
    </Modal>
  )
}
