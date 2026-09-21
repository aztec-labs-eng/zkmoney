import { useEffect, useRef, useState } from "react"
import {
  type PasskeyHint as WebAuthnHint,
  type PhoneReach,
  PhoneUnreachableError,
  currentDevicePosture,
  currentPhoneReach,
  isPasskeyPolicyError,
  mayStartLaptopCeremony,
} from "@obsidion/passkey-web"
import iconFeatureAt from "../assets/icon-feature-at.svg"
import iconInstall from "../assets/icon-install.svg"
import iconKey from "../assets/icon-key.svg"
import iconUserFollow from "../assets/icon-user-follow.svg"
import iconUserSearch from "../assets/icon-user-search.svg"
import { GlassPill, GradientButton } from "../components/Chrome"
import { IosFloorNotice } from "../components/IosFloorNotice"
import { Modal, Spinner } from "../components/Modal"
import { PasskeyRefusal, type RefusalState } from "../components/PasskeyRefusal"
import { PhoneSteps } from "../components/PhoneSteps"
import { ReportErrorLink } from "../components/ReportError"
import { ping, pingOncePerVisit, type ReserveFailureCode } from "../lib/metrics"
import { checkNameAvailability, type NameAvailability } from "../registration/accountServiceClient"
import {
  completeReservation,
  reserveName,
  selectCampaignIdentity,
  type IdentityEntry,
  type ReserveOutcome,
} from "../registration/campaignAccount"
import { toWaitlistUser } from "../auth"
import { rememberReservation } from "../registration/handoff"
import { tagForHandle, type WaitlistUser } from "../mocks"
import { useApp } from "../state/app"
import { bareTagError, isBareTag } from "../tagShape"

const ENS_DOMAIN = import.meta.env.VITE_ENS_DOMAIN || "oxidestaging.eth"

/** Which surface an entry click came from, so a cancel or a dismissed sheet returns there. */
type From = "pick" | "explain"

type Step =
  | { id: "pick" }
  | { id: "explain" }
  | { id: "phoneSteps"; from: From; reach: PhoneReach }
  | { id: "busy"; label: string; cancellable?: boolean }
  | { id: "taken"; handle: string }
  | { id: "blocked"; handle: string }
  | { id: "retry"; handle: string }
  | { id: "refused"; reason: RefusalState; from: From }
  | { id: "error"; message?: string; cause?: unknown }

function normalizeHandle(raw: string): string {
  return raw.trim().toLowerCase().replace(/^@/, "")
}

/** Pause after the last keystroke before the availability check fires. */
const AVAILABILITY_DEBOUNCE_MS = 400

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
 * `@obsidion/passkey-web` (src/registration/campaignAccount.ts): a laptop is walked through the
 * phone steps before the ceremony, and every policy refusal is shown in the campaign's words.
 */
export function Register({ onClose }: { onClose: () => void }) {
  const { join } = useApp()
  const [handle, setHandle] = useState("")
  const [step, setStep] = useState<Step>({ id: "pick" })

  /** The entry in flight: what a cancel returns to and what a retry re-runs. */
  const attempt = useRef<{ entry: IdentityEntry; handle: string; from: From } | null>(null)
  /** Bumped to drop a probe whose result arrives after a cancel. */
  const probeToken = useRef(0)
  const mounted = useRef(true)
  /** What "Try again" re-runs, set by whichever stage failed. */
  const resume = useRef<() => void>(() => {})
  useEffect(() => {
    mounted.current = true
    return () => void (mounted.current = false)
  }, [])

  const validFormat = isBareTag(handle)
  const live = useLiveAvailability(handle, validFormat)
  const liveTaken = live.status === "reserved" || live.status === "blocked"

  const failed = (code: ReserveFailureCode) => ping("campaign_reserve_failed", { code })

  const fallbackUser = (finalHandle: string): WaitlistUser => ({
    handle: finalHandle,
    tag: tagForHandle(finalHandle),
    avatarUrl: new URL("../assets/avatar-goose.png", import.meta.url).href,
    inviteCountGeneral: 0,
    inviteCountShareOnX: 0,
    // A name just reserved has earned nothing yet; the next session read settles it.
    tagEarned: false,
  })

  /** A dismissed sheet surfaces as NotAllowedError: return to where the click came from, quietly. */
  const onCeremonyError = (err: unknown, from: From) => {
    if ((err as { name?: string } | null)?.name === "NotAllowedError") {
      failed("passkey_cancelled")
      setStep({ id: from })
      return
    }
    failed("retry")
    resume.current = () => void beginEntry(attempt.current!.entry, from)
    if (isPasskeyPolicyError(err)) {
      setStep({ id: "refused", reason: { name: err.name, message: err.message }, from })
      return
    }
    setStep({ id: "error", message: err instanceof Error ? err.message : undefined, cause: err })
  }

  const runComplete = async () => {
    const a = attempt.current
    if (!a) return
    setStep({ id: "busy", label: `Reserving @${a.handle}…` })
    try {
      const user = toWaitlistUser(await completeReservation(a.handle)) ?? fallbackUser(a.handle)
      join(user)
    } catch (err) {
      failed("retry")
      resume.current = () => void runComplete()
      setStep({ id: "error", message: err instanceof Error ? err.message : undefined, cause: err })
    }
  }

  const runReserve = async () => {
    const a = attempt.current
    if (!a) return
    setStep({ id: "busy", label: `Reserving @${a.handle}…` })
    let outcome: ReserveOutcome
    try {
      outcome = await reserveName(a.handle, ENS_DOMAIN)
    } catch (err) {
      failed("retry")
      resume.current = () => void runReserve()
      setStep({ id: "error", message: err instanceof Error ? err.message : undefined, cause: err })
      return
    }
    if (outcome.kind === "taken") {
      failed("taken")
      setStep({ id: "taken", handle: a.handle })
      return
    }
    if (outcome.kind === "blocked") {
      failed("blocked")
      setStep({ id: "blocked", handle: a.handle })
      return
    }
    if (outcome.kind === "retry") {
      failed("retry")
      resume.current = () => void runReserve()
      setStep({ id: "retry", handle: a.handle })
      return
    }
    const terms = outcome.claim.terms
    const free = terms ? terms.reduced === true : Boolean(outcome.claim.waiver)
    const holdEndsAt = Number(outcome.claim.hold?.deadline) * 1000
    rememberReservation({
      handle: a.handle,
      free,
      deadline: outcome.claim.deadline,
      reservedAt: Date.now(),
      holdEndsAt: Number.isFinite(holdEndsAt) && holdEndsAt > 0 ? holdEndsAt : undefined,
      terms,
    })
    ping("campaign_reserved", { fee_waived: free })
    await runComplete()
  }

  /**
   * Runs the ceremony `attempt` names on the route the user picked, then reserves; a policy refusal
   * or a cancel is caught. A phone picks no route: its sheet offers the two classes it may use.
   */
  const runSelectAndReserve = async (laptopHints?: readonly WebAuthnHint[]) => {
    const a = attempt.current
    if (!a) return
    setStep({
      id: "busy",
      label:
        a.entry === "create" ? "Creating account with passkey…" : "Entering with your passkey…",
    })
    ping("campaign_reserve_started")
    try {
      await selectCampaignIdentity(a.entry, a.handle, laptopHints)
    } catch (err) {
      onCeremonyError(err, a.from)
      return
    }
    await runReserve()
  }

  /**
   * Every explicit entry click starts here. On a laptop the browser is probed for a phone route and
   * the steps are shown; the ceremony runs only on the Continue click. On a phone it runs at
   * once. A probe that resolves after a cancel, or on an unmounted screen, is dropped.
   */
  const beginEntry = async (entry: IdentityEntry, from: From) => {
    if (!validFormat) return
    const normalized = normalizeHandle(handle)
    attempt.current = { entry, handle: normalized, from }
    if (currentDevicePosture() !== "laptop") {
      await runSelectAndReserve()
      return
    }
    const token = ++probeToken.current
    setStep({ id: "busy", label: "Checking your phone…", cancellable: true })
    let reach: Awaited<ReturnType<typeof currentPhoneReach>>
    try {
      reach = await currentPhoneReach("laptop")
    } catch {
      reach = "unknown"
    }
    if (!mounted.current || probeToken.current !== token) return
    if (!mayStartLaptopCeremony(reach)) {
      const err = new PhoneUnreachableError()
      resume.current = () => void beginEntry(entry, from)
      setStep({ id: "refused", reason: { name: err.name, message: err.message }, from })
      return
    }
    setStep({ id: "phoneSteps", from, reach })
  }

  const cancelProbe = () => {
    probeToken.current++
    setStep({ id: attempt.current?.from ?? "pick" })
  }

  // Proactive check on "Continue", BEFORE the passkey steps: warn on a taken/blocked name up front
  // instead of after a wasted ceremony. "available" or "unknown" fall through to the explain step.
  const onContinue = async () => {
    if (!validFormat) return
    const normalized = normalizeHandle(handle)
    let availability = live.status
    if (availability === null || availability === "unknown") {
      setStep({ id: "busy", label: "Checking availability…" })
      availability = await checkNameAvailability(normalized)
    }
    if (availability === "reserved") return setStep({ id: "taken", handle: normalized })
    if (availability === "blocked") return setStep({ id: "blocked", handle: normalized })
    setStep({ id: "explain" })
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
    const from = step.from
    return (
      <Modal onClose={() => setStep({ id: from })}>
        <div className="lcw-sheet-form">
          <PhoneSteps
            onChoose={(hint) => void runSelectAndReserve([hint])}
            onCancel={() => setStep({ id: from })}
            reach={step.reach}
          />
        </div>
      </Modal>
    )
  }

  if (step.id === "refused") {
    return (
      <Modal className="lcw-sheet--result" onClose={() => setStep({ id: "pick" })}>
        <PasskeyRefusal
          error={step.reason}
          onRetry={() => resume.current()}
          onBack={() => setStep({ id: "pick" })}
        />
      </Modal>
    )
  }

  if (step.id === "explain") {
    const name = normalizeHandle(handle)
    return (
      <Modal onClose={() => setStep({ id: "pick" })}>
        <div className="lcw-sheet-form">
          <span className="lcw-sheet-form__badge">
            <img src={iconUserFollow} alt="" width={32} height={32} />
          </span>
          <h2 className="lcw-sheet-form__title">Welcome {name}!</h2>
          <ul className="lcw-facts">
            <li>
              <img src={iconFeatureAt} alt="" width={20} height={20} />
              Reserve &lsquo;{name}.zk.money&rsquo; as your zk.money payments @tag.
            </li>
            <li>
              <img src={iconKey} alt="" width={20} height={20} />
              Sign in with a passkey. No password, no seed phrase.
            </li>
            <li>
              <img src={iconInstall} alt="" width={20} height={20} />
              Synced by your passkey manager, so there&rsquo;s nothing to write down. A security key
              keeps the only copy.
            </li>
          </ul>
          <IosFloorNotice />
          <div className="lcw-sheet-form__actions">
            <GradientButton onClick={() => void beginEntry("create", "explain")}>
              Reserve with passkey
            </GradientButton>
            <p className="lcw-sheet-form__alt">
              Already have an account?{" "}
              <button
                className="lcw-textlink"
                onClick={() => void beginEntry("passkey", "explain")}
              >
                Show passkeys
              </button>
            </p>
          </div>
        </div>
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
          <div
            className={
              "lcw-field__input" +
              ((handle && !validFormat) || liveTaken ? " lcw-field__input--error" : "") +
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
            {liveTaken && (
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
            <p className="lcw-field__error">
              Tag not available.{" "}
              {/* The holder (no session: expired, cleared, another browser) refreshes it with the
                  same passkey; the claim server only refuses a DIFFERENT key. */}
              <button
                className="lcw-field__link"
                onClick={() => void beginEntry("passkey", "pick")}
              >
                Yours? Enter with your passkey
              </button>
            </p>
          )}
          {live.status === "blocked" && <p className="lcw-field__error">Tag not available</p>}
        </div>
        <IosFloorNotice />
        <div className="lcw-sheet-form__actions">
          <GradientButton onClick={() => void onContinue()} disabled={!validFormat || liveTaken}>
            Reserve tag
          </GradientButton>
        </div>
      </div>
    </Modal>
  )
}
