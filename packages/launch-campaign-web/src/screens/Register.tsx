import { useEffect, useState } from "react"
import { GlassPill, GradientButton } from "../components/Chrome"
import { Modal, Spinner } from "../components/Modal"
import { ReportErrorLink } from "../components/ReportError"
import { ping, pingOncePerVisit, type ReserveFailureCode } from "../lib/metrics"
import { checkNameAvailability, type NameAvailability } from "../registration/accountServiceClient"
import {
  reserveName,
  type IdentityEntry,
  type ReserveOutcome,
} from "../registration/campaignAccount"
import { fetchSessionUser } from "../auth"
import { FREE_TAG_WINDOW_DAYS, rememberReservation } from "../registration/handoff"
import { tagForHandle, type WaitlistUser } from "../mocks"
import { useApp } from "../state/app"
import { useAdmissionPeek } from "../state/useAdmission"

const ENS_DOMAIN = import.meta.env.VITE_ENS_DOMAIN || "oxidestaging.eth"

/** Bare tag rules: lowercase letters, digits, single internal hyphens, 3-30 chars. Mirrors the
 * ENS label shape the wire nameHash commits to (registration-fee.md). */
const HANDLE_RE = /^[a-z0-9][a-z0-9-]{1,28}[a-z0-9]$/

type Step =
  | { id: "pick" }
  | { id: "explain" }
  | { id: "busy"; label: string }
  | { id: "reserved"; handle: string; deadline?: string }
  | { id: "taken"; handle: string }
  | { id: "blocked"; handle: string }
  | { id: "retry"; handle: string }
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

/** Remaining time, floored at 0. m:ss under an hour (the usual prod deadline), coarsening to "Xh Ym"
 * and "Xd Yh" for longer windows (sandbox L1 block time can sit days off wall-clock). */
function formatRemaining(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  const d = Math.floor(total / 86400)
  const h = Math.floor((total % 86400) / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  if (d > 0) return `${d}d ${h}h`
  if (h > 0) return `${h}h ${String(m).padStart(2, "0")}m`
  return `${m}:${String(s).padStart(2, "0")}`
}

/** How long the reservation is held, ticking down from the NameClaim `deadline` (unix seconds).
 * Reservations churn fast by design (registration-fee.md Campaign: short deadlines free the name),
 * so this is a live "deposit before it lapses" timer, not a static date. */
function ReservedCountdown({ deadline }: { deadline: string }) {
  const deadlineMs = Number(deadline) * 1000
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  if (!Number.isFinite(deadlineMs) || deadlineMs <= 0) return null
  const remaining = deadlineMs - now
  return (
    <p className="lcw-result__timer">
      {remaining > 0 ? `Expires in ${formatRemaining(remaining)}.` : "Expired. Reserve again."}
    </p>
  )
}

/**
 * Pick a name, reserve it through the claim server, and hand off to the wallet
 * (registration-fee.md Campaign). Reserving creates the campaign account (a passkey-backed
 * identity, replacing X sign-in) on the same click — see src/registration/campaignAccount.ts.
 */
export function Register({ onClose }: { onClose: () => void }) {
  const { join } = useApp()
  const [handle, setHandle] = useState("")
  const [step, setStep] = useState<Step>({ id: "pick" })
  // Reserving signs the user in, which is what gives them a rank: fetch on reaching "reserved".
  const position = useAdmissionPeek(step.id === "reserved")

  const validFormat = HANDLE_RE.test(handle)
  const live = useLiveAvailability(handle, validFormat)
  const liveTaken = live.status === "reserved" || live.status === "blocked"

  const continueToQueue = async (finalHandle: string) => {
    // The reserve flow set the handle server-side (update-user); pull the session so the queue
    // screens key off the real one, not a mock.
    const user: WaitlistUser = (await fetchSessionUser().catch(() => null)) ?? {
      handle: finalHandle,
      tag: tagForHandle(finalHandle),
      avatarUrl: new URL("../assets/avatar-goose.png", import.meta.url).href,
      inviteCountGeneral: 0,
      inviteCountShareOnX: 0,
    }
    join(user)
  }

  // Proactive check on "Continue", BEFORE the passkey ceremony: warn on a taken/blocked name up
  // front instead of after a wasted passkey + reserve round trip. "available" or "unknown" (the
  // claim server's /domain/available is unshipped, or unreachable) both fall through to the passkey
  // step — reserve stays the authority, so a missing check never blocks a name pick.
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

  const submit = async (entry: IdentityEntry) => {
    if (!validFormat) return
    const normalized = normalizeHandle(handle)
    setStep({
      id: "busy",
      label: entry === "create" ? "Creating account with passkey…" : "Entering with your passkey…",
    })
    ping("campaign_reserve_started")
    const failed = (code: ReserveFailureCode) => ping("campaign_reserve_failed", { code })
    try {
      const outcome: ReserveOutcome = await reserveName(normalized, ENS_DOMAIN, entry)
      if (outcome.kind === "reserved") {
        setStep({ id: "busy", label: `Reserving @${normalized}…` })
        const res = await fetch("/api/auth/update-user", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ handle: normalized }),
        })
        if (!res.ok) throw new Error("could not save the name")
        // The operator's signed terms decide the amounts; the window only stands in until a claim
        // exists. Keep the struct itself so the wallet is handed the signature, not a guess.
        const terms = outcome.claim.terms
        const free = terms ? terms.fee === "0" : Boolean(outcome.claim.waiver)
        rememberReservation({
          handle: normalized,
          free,
          deadline: outcome.claim.deadline,
          reservedAt: Date.now(),
          terms,
        })
        ping("campaign_reserved", { fee_waived: free })
        setStep({ id: "reserved", handle: normalized, deadline: outcome.claim.deadline })
      } else if (outcome.kind === "taken") {
        failed("taken")
        setStep({ id: "taken", handle: normalized })
      } else if (outcome.kind === "blocked") {
        failed("blocked")
        setStep({ id: "blocked", handle: normalized })
      } else {
        failed("retry")
        setStep({ id: "retry", handle: normalized })
      }
    } catch (err) {
      // A dismissed WebAuthn prompt surfaces as NotAllowedError; everything else is retryable.
      failed(
        (err as { name?: string } | null)?.name === "NotAllowedError"
          ? "passkey_cancelled"
          : "retry",
      )
      setStep({ id: "error", message: err instanceof Error ? err.message : undefined, cause: err })
    }
  }

  if (step.id === "busy") {
    return (
      <Modal>
        <div className="lcw-signing">
          <Spinner />
          <p>{step.label}</p>
        </div>
      </Modal>
    )
  }

  if (step.id === "explain") {
    const name = normalizeHandle(handle)
    return (
      <Modal onClose={() => setStep({ id: "pick" })}>
        <div className="lcw-verify">
          <h2 className="lcw-verify__title">
            Welcome <br />@{name}
          </h2>
          <ul className="lcw-facts">
            <li>
              <svg width="20" height="20" viewBox="0 0 24 24" fill="#56e79d" aria-hidden>
                <path d="M12.65 10C11.83 7.67 9.61 6 7 6c-3.31 0-6 2.69-6 6s2.69 6 6 6c2.61 0 4.83-1.67 5.65-4H17v4h4v-4h2v-4H12.65zM7 14c-1.1 0-2-.9-2-2s.9-2 2-2 2 .9 2 2-.9 2-2 2z" />
              </svg>
              Create your account with a passkey. No password to remember.
            </li>
            <li>
              <svg width="20" height="20" viewBox="0 0 24 24" fill="#56e79d" aria-hidden>
                <path d="M19.35 10.04C18.67 6.59 15.64 4 12 4 9.11 4 6.6 5.64 5.35 8.04 2.34 8.36 0 10.91 0 14c0 3.31 2.69 6 6 6h13c2.76 0 5-2.24 5-5 0-2.64-2.05-4.78-4.65-4.96zM10 17l-3.5-3.5 1.41-1.41L10 14.17 15.18 9l1.41 1.41L10 17z" />
              </svg>
              It&rsquo;s backed up automatically. Nothing to write down.
            </li>
            <li>
              <svg width="20" height="20" viewBox="0 0 24 24" fill="#56e79d" aria-hidden>
                <path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10c1.73 0 3.36-.44 4.79-1.22l-.8-1.79C15.06 19.63 13.58 20 12 20c-4.41 0-8-3.59-8-8s3.59-8 8-8 8 3.59 8 8v1.43c0 .79-.71 1.57-1.5 1.57s-1.5-.78-1.5-1.57V12c0-2.21-1.79-4-4-4s-4 1.79-4 4 1.79 4 4 4c1.11 0 2.11-.45 2.84-1.18.65.72 1.63 1.18 2.66 1.18 1.85 0 3.5-1.5 3.5-3.57V12c0-5.52-4.48-10-10-10zm0 14c-1.1 0-2-.9-2-2s.9-2 2-2 2 .9 2 2-.9 2-2 2z" />
              </svg>
              Then reserve @{name} as your zk.money payments tag.
            </li>
          </ul>
          <div className="lcw-verify__sign">
            <GradientButton onClick={() => void submit("create")}>Create account</GradientButton>
            <button
              className="lcw-textlink lcw-verify__enter"
              onClick={() => void submit("passkey")}
            >
              Enter with your passkey
            </button>
          </div>
        </div>
      </Modal>
    )
  }

  if (step.id === "reserved") {
    return (
      <Modal className="lcw-sheet--result">
        <div className="lcw-result">
          <svg width="48" height="48" viewBox="0 0 24 24" fill="#56e79d" aria-hidden>
            <path d="M12 2a10 10 0 1 1 0 20 10 10 0 0 1 0-20Zm4.7 6.7-6 6-2.4-2.4-1.4 1.4 3.8 3.8 7.4-7.4-1.4-1.4Z" />
          </svg>
          <p className="lcw-result__caption">
            {`FREE IF YOU DEPOSIT WITHIN ${FREE_TAG_WINDOW_DAYS} DAYS`}
          </p>
          <h2>@{step.handle} is reserved</h2>
          {step.deadline && <ReservedCountdown deadline={step.deadline} />}
          <p>
            {position !== null ? `You're #${position.toLocaleString("en-US")} in line. ` : ""}
            Deposit for instant access anytime from your queue.
          </p>
          <GradientButton onClick={() => void continueToQueue(step.handle)}>
            See your place in line
          </GradientButton>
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
          <GlassPill onClick={() => setStep({ id: "pick" })}>Try again</GlassPill>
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
      <div className="lcw-verify">
        <h2 className="lcw-verify__title">Pick your name</h2>
        <p className="lcw-verify__subtext">This becomes your payment tag. Share it with anyone.</p>
        <div className="lcw-field">
          <p className="lcw-field__label">Your name</p>
          <div
            className={
              "lcw-field__input" +
              ((handle && !validFormat) || liveTaken ? " lcw-field__input--error" : "") +
              (live.status === "available" ? " lcw-field__input--ok" : "")
            }
          >
            <span className="lcw-register__at">@</span>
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
              <svg
                className="lcw-field__status lcw-field__status--ok"
                viewBox="0 0 24 24"
                fill="currentColor"
                aria-label="Available"
                role="img"
              >
                <path d="M9 16.2 4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4L9 16.2Z" />
              </svg>
            )}
            {liveTaken && (
              <svg
                className="lcw-field__status lcw-field__status--taken"
                viewBox="0 0 24 24"
                fill="currentColor"
                aria-label="Not available"
                role="img"
              >
                <path d="M19 6.4 17.6 5 12 10.6 6.4 5 5 6.4l5.6 5.6L5 17.6 6.4 19l5.6-5.6 5.6 5.6 1.4-1.4-5.6-5.6L19 6.4Z" />
              </svg>
            )}
          </div>
          {handle && !validFormat && (
            <p className="lcw-field__error">
              Lowercase letters and numbers, 3-30 characters, no leading or trailing hyphen.
            </p>
          )}
          {live.status === "reserved" && (
            <p className="lcw-field__error">
              @{normalizeHandle(handle)} is already taken.{" "}
              {/* The holder (no session: expired, cleared, another browser) refreshes it with the
                  same passkey; the claim server only refuses a DIFFERENT key. */}
              <button className="lcw-field__link" onClick={() => void submit("passkey")}>
                Yours? Enter with your passkey
              </button>
            </p>
          )}
          {live.status === "blocked" && (
            <p className="lcw-field__error">@{normalizeHandle(handle)} isn&rsquo;t available.</p>
          )}
        </div>
        <div className="lcw-verify__sign">
          <GradientButton onClick={() => void onContinue()} disabled={!validFormat || liveTaken}>
            Continue
          </GradientButton>
        </div>
      </div>
    </Modal>
  )
}
