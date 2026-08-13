import { useEffect, useRef, useState, useSyncExternalStore } from "react"
import { useLocation, useNavigate, useParams } from "react-router-dom"
import {
  isRegistrationEscalated,
  useAccountContext,
  useAztecContext,
  useConfigValue,
  type NameClaimResponse,
  type OxideResumeOutcome,
  type PendingRegistrationRecord,
  type XSessionCredential,
} from "@obsidion/front-core"
import { AUTH_TYPE } from "@obsidion/sdk"
import { Card, PrimaryGradientButton } from "@obsidion/web-ds"
import { getConfig } from "../../config/env"
import { fireEvent, lapTimer } from "../../lib/analytics"
import { useAsyncAction, useNextRoute } from "../../ui/hooks"
import { loadWalletIdentity, saveWalletIdentity } from "../identity/walletIdentity"
import {
  buildRetrySignDeps,
  claimTag,
  collectOnboardingKeys,
  getClaimStatus,
  PasskeyMismatchError,
  reusePasskeyAccount,
  signInWithX,
  type ClaimTagOutcome,
  type OnboardingKeys,
} from "./oxideOnboarding"
import {
  abandonPendingRegistration,
  buildWebDetectionDeps,
  cacheConfirmedNameClaim,
  getPendingStore,
  runDetectionTick,
} from "./webRegistration"
import { AnalyticsConsentModal } from "./AnalyticsConsentModal"
import { LostRegistrationNoticeCard } from "./LostRegistrationNoticeCard"
import { EmailStep } from "./steps/EmailStep"
import { LandingStep } from "./steps/LandingStep"
import { PasskeyStep } from "./steps/PasskeyStep"

type Step = "landing" | "passkey" | "email" | "pending"

// Age past which a stuck claim warrants the retry lead and the urgency copy. Presentation only —
// the machine guards the claim budget.
const PENDING_URGENCY_MS = 5 * 60_000
const URGENCY_TICK_MS = 30_000
// A background confirm writes the identity moments after the record close — wait it out before
// discriminating on identity presence.
const CONFIRM_SETTLE_MS = 1_500

const BUSY_LABELS = {
  signin: "Waiting for X sign-in…",
  passkey: "Confirm your passkey…",
  checking: "Checking your claim…",
} as const

const subscribePendingStore = (onChange: () => void) => getPendingStore().onListChanged(onChange)

/** A fresh op could help: no custody bookmark, escalation, a failed receipt, or expiry-scale age. */
const retryWarranted = (record: PendingRegistrationRecord, nowMs: number): boolean =>
  (record.userOpHash === undefined && record.attempt === undefined) ||
  isRegistrationEscalated(record, nowMs) ||
  record.receiptFailedHash !== undefined ||
  nowMs - record.startTime > PENDING_URGENCY_MS

/**
 * Claim wizard (/claim/:handle?). Step order follows the key-derivation chain:
 * the X session gates the NameClaim, but the passkey must exist BEFORE the
 * claim — the claimed OxideAccount is CREATE2-derived from the bootstrap key,
 * which derives from the passkey's PRF. An already-claimed handle
 * short-circuits to /enter.
 *
 * The claim returns as soon as the bundler holds the op, and the wizard ends
 * there: the L2 subscription rides the account's first sponsored batch, so no
 * setup step depends on this session. An open durable record enters at the
 * pending step. Its same-tag retry — a FORCED resume tick over the record,
 * with sign-deps built lazily (in-memory keys, or X sign-in + passkey reuse) —
 * leads only when the record says a fresh op could help (retryWarranted); a
 * healthy in-flight record leads with the status check instead. Start-over
 * renders only while abandonment can succeed.
 */
export function OnboardingScreen() {
  const { handle: routeHandle } = useParams()
  const { pathname } = useLocation()
  const navigate = useNavigate()
  const config = getConfig()
  const { obsidionWallet } = useAztecContext()
  const { createAccount, setObsidionAccount } = useAccountContext()
  const next = useNextRoute()
  // Omit empty `next` so a direct /claim visit doesn't write `{ next: undefined }` into history.
  const go = (to: string) => navigate(to, { replace: true, ...(next ? { state: { next } } : {}) })

  // Any open record lands on the pending step, whether or not its op reached the bundler: the tag
  // is unconfirmed either way, and this step is where web offers the retry, the status check, and
  // the start-over. It is also where the tag surfaces link back to. Sponsored account setup is
  // deferred to the first sponsored batch (subscribeContext), so there is no L2 step to resume.
  // The snapshot only seeds the initial step/handle — the pending surface reads the live record.
  const [openRecord] = useState(() => getPendingStore().current())
  const [step, setStep] = useState<Step>(() => (openRecord ? "pending" : "landing"))
  const [handle, setHandle] = useState(routeHandle ?? openRecord?.tag ?? "")
  const [pendingReason, setPendingReason] = useState<"ambiguous" | "needs_signin">()
  // No-keys retry is two explicit clicks (sign in, then the passkey assertion in its own
  // user-activation window). Memory-only: a reload resets to the sign-in stage.
  const [retryStage, setRetryStage] = useState<"signin" | "passkey">("signin")
  const [busyStage, setBusyStage] = useState<keyof typeof BUSY_LABELS>()
  const [inlineNotice, setInlineNotice] = useState<string>()
  const [lastCheckedAt, setLastCheckedAt] = useState<number>()
  const [nowMs, setNowMs] = useState(() => Date.now())
  const { busy, run } = useAsyncAction()
  const addressRef = useRef<string | undefined>(undefined)
  // The claim/FPC steps run after the account exists — thread the derived key
  // material + the account-service claim between them.
  const keysRef = useRef<OnboardingKeys | undefined>(undefined)
  const claimRef = useRef<NameClaimResponse | undefined>(undefined)
  // Survives a reload from the durable record, so the pending step still knows which account it
  // is watching — including after a terminal close makes the record invisible to current().
  const oxideAccountRef = useRef<string | undefined>(openRecord?.account)
  // The X session credential gates every account-service call in this burst. Deliberately a ref and
  // never persisted: it dies with the tab, so the wallet carries no live link to a social account.
  const credentialRef = useRef<XSessionCredential | undefined>(undefined)
  // Keys recovered via the pending step's passkey reuse end at the identity write, never the
  // email step / finishOnboarding — that funnel belongs to live claim sessions.
  const recoveredRef = useRef(false)
  const retryInFlight = useRef(false)

  // Lets the user abandon an X sign-in: COOP hides the popup once it navigates to x.com, so an
  // abandoned consent page is otherwise only caught by the 5-minute timeout.
  const signInAbort = useRef<AbortController | undefined>(undefined)

  // Live record: escape predicate, urgency clock, feedback line, and terminal routing all read
  // this, never the mount snapshot. RecordStorage emits on every field write.
  const record = useSyncExternalStore(subscribePendingStore, () => {
    const store = getPendingStore()
    return store.current() ?? (oxideAccountRef.current ? store.get(oxideAccountRef.current) : null)
  })
  useEffect(() => {
    if (record) oxideAccountRef.current = record.account
  }, [record])

  // Opt-in consent, prompted once and persisted either way. The funnel starts at the decision, so a
  // granting user's first event is not dropped behind the modal. `asked` only ever goes false→true,
  // so this effect fires exactly once.
  const { value: asked, setValue: setAsked } = useConfigValue("analyticsAsked")
  const { setValue: setConsent } = useConfigValue("analyticsConsent")
  const startedAtRef = useRef<number>(performance.now())
  useEffect(() => {
    if (!asked) return
    startedAtRef.current = performance.now()
    fireEvent("onboarding_started", { has_claim_link: !!routeHandle })
  }, [asked, routeHandle])

  const signIn = (chosenHandle: string) =>
    run(async () => {
      signInAbort.current = new AbortController()
      const elapsed = lapTimer()
      const session = await signInWithX(chosenHandle, config, signInAbort.current.signal)
      credentialRef.current = session.credential
      setHandle(session.handle)
      const status = await getClaimStatus(session.handle, config)
      fireEvent("onboarding_signin_completed", { duration_ms: elapsed(), claim_status: status })
      if (status === "claimed") go(`/enter?handle=${encodeURIComponent(session.handle)}`)
      else setStep("passkey")
    }, "signin")

  const claimWithAnalytics = (keys: OnboardingKeys) => {
    const elapsed = lapTimer()
    const lap = lapTimer()
    return claimTag(handle, keys, config, credentialRef.current, (stage) =>
      fireEvent("onboarding_oxide_stage", { stage, prev_stage_ms: lap() }),
    ).then((outcome) => {
      // `onboarding_tag_claimed` means CONFIRMED on-chain — an already-registered name proves it
      // here; a submitted op fires it from the detection tick once the Registry read settles, with
      // custody_to_confirmed_ms from the durable record. Custody alone gets its own event.
      if (outcome.kind === "custody" && outcome.confirmed) {
        fireEvent("onboarding_tag_claimed", { duration_ms: elapsed() })
        // The detection tick that normally writes this cache never runs for a session that saw
        // confirmation itself — its record closes with no tick in between.
        cacheConfirmedNameClaim(config, {
          account: outcome.oxideAccount,
          tag: handle,
          l2Address: keys.account.getAddress().toString(),
        })
      } else if (outcome.kind === "custody") {
        fireEvent("onboarding_tag_custody", { duration_ms: elapsed() })
      }
      return outcome
    })
  }

  /** Route a claim outcome: custody unlocks the L2 step; pending is resumable, never failure copy. */
  const applyClaimOutcome = (outcome: ClaimTagOutcome) => {
    claimRef.current = outcome.claim
    oxideAccountRef.current = outcome.oxideAccount
    if (outcome.kind === "custody") {
      setPendingReason(undefined)
      setStep("email")
    } else {
      setPendingReason(outcome.reason)
      setStep("pending")
    }
  }

  const createAndClaim = () =>
    run(async () => {
      const elapsed = lapTimer()
      // Fresh passkey account — same front-core path as mobile.
      const account = await createAccount(false, AUTH_TYPE.WEB_AUTHN, () => {}, handle)
      fireEvent("onboarding_account_created", { duration_ms: elapsed(), mode: "create" })
      const keys = await collectOnboardingKeys(account)
      keysRef.current = keys
      addressRef.current = account.getAddress().toString()
      applyClaimOutcome(await claimWithAnalytics(keys))
    }, "create_account")

  const reuseAndClaim = () =>
    run(async () => {
      if (!obsidionWallet) throw new Error("wallet not ready — try again in a moment")
      const elapsed = lapTimer()
      const keys = await reusePasskeyAccount(obsidionWallet)
      setObsidionAccount(keys.account)
      fireEvent("onboarding_account_created", { duration_ms: elapsed(), mode: "reuse" })
      keysRef.current = keys
      addressRef.current = keys.account.getAddress().toString()
      applyClaimOutcome(await claimWithAnalytics(keys))
    }, "reuse_account")

  /** Reloaded-tab completion: the record carries the identity and no wizard step remains. */
  const enterWithRecordIdentity = (rec: PendingRegistrationRecord) => {
    saveWalletIdentity({
      handle: rec.tag,
      address: rec.l2Address,
      claimedAt: Date.now(),
      ...(rec.phase !== "confirmed" ? { pending: true } : {}),
    })
    // All navigations in this screen replace: onboarding panes must never be back targets once in
    // the wallet (useBack pops history), and a pushed /enter hop would keep /claim behind it.
    go(next ?? "/")
  }

  /** Drop a `/claim/:handle` pin so the landing tag input is editable. */
  const steerToLanding = () => {
    setPendingReason(undefined)
    setRetryStage("signin")
    setStep("landing")
    if (pathname.startsWith("/claim")) go("/claim")
  }

  /**
   * Route a tick outcome for the record the tick was pinned to. Only the machine's own typed
   * outcome may write an identity; a close observed via the pinned record's phase is routed
   * fail-closed — phase `confirmed` covers needs_recovery too, so that branch discriminates on
   * identity presence and never fabricates one. Terminal phase is consulted before any
   * stored-hash success heuristic. Returns false while the registration is still pending.
   */
  const routeSettledOutcome = (
    outcome: OxideResumeOutcome,
    pinned: PendingRegistrationRecord,
  ): boolean => {
    if (outcome === "needs_recovery") {
      go("/enter")
      return true
    }
    if (outcome === "taken" || outcome === "failed") {
      steerToLanding()
      return true
    }
    const latest = getPendingStore().get(pinned.account)
    if (outcome === "confirmed") {
      setPendingReason(undefined)
      if (keysRef.current && !recoveredRef.current) setStep("email")
      else enterWithRecordIdentity(latest ?? pinned)
      return true
    }
    if (latest?.phase === "failed_taken" || latest?.phase === "failed_terminal") {
      steerToLanding()
      return true
    }
    if (latest?.phase === "confirmed") {
      setPendingReason(undefined)
      const identity = loadWalletIdentity()
      go(identity && identity.handle === latest.tag ? (next ?? "/") : "/enter")
      return true
    }
    return false
  }

  /**
   * The forced resume tick — the machine decides between detection, in-window replay, and
   * re-sign; the UI never destroys the record's custody bookmarks. Sign-deps stay lazy: the
   * machine invokes them only when a tick actually reaches the re-sign branch.
   */
  const forcedTick = async (rec: PendingRegistrationRecord) => {
    setBusyStage("checking")
    const deps = await buildWebDetectionDeps(config, {
      getSignDeps: async () =>
        keysRef.current ? buildRetrySignDeps(keysRef.current, config, credentialRef.current) : null,
    })
    const outcome = await runDetectionTick(deps, {
      force: true,
      expectedRecord: { account: rec.account, nameHash: rec.nameHash },
    })
    if (routeSettledOutcome(outcome, rec)) return
    setNowMs(Date.now())
    setLastCheckedAt(Date.now())
  }

  /** X sign-in pinned to the record's tag. The user's own cancel is consumed, not reported. */
  const freshSignIn = async (tag: string): Promise<boolean> => {
    setBusyStage("signin")
    signInAbort.current = new AbortController()
    const elapsed = lapTimer()
    try {
      const session = await signInWithX(tag, config, signInAbort.current.signal)
      credentialRef.current = session.credential
      setPendingReason(undefined)
      fireEvent("onboarding_signin_completed", { duration_ms: elapsed(), retry: true, tag })
      return true
    } catch (err) {
      if (err instanceof Error && err.message === "X sign-in was cancelled") return false
      throw err
    }
  }

  /**
   * Primary recovery: a forced tick over the open record, sign-deps built lazily per leg. Keys in
   * memory ride a credential-validity check (a stale credential's 401 degrades to a silent backoff
   * inside the machine, so sign in first). No keys takes two explicit clicks — sign in, then the
   * passkey assertion in its own user-activation window, reused and verified against the record's
   * l2Address before anything commits.
   */
  const retryClaim = () => {
    // Guarded BEFORE run: a second click must not toggle the shared busy state off mid-flight.
    const rec = getPendingStore().current()
    if (!rec || retryInFlight.current) return
    retryInFlight.current = true
    return run(async () => {
      try {
        setInlineNotice(undefined)
        if (keysRef.current) {
          if (!credentialRef.current?.valid && !(await freshSignIn(rec.tag))) return
          await forcedTick(rec)
          return
        }
        if (retryStage === "signin") {
          if (await freshSignIn(rec.tag)) setRetryStage("passkey")
          return
        }
        // The staged credential is memory-only; one that expired between the clicks re-runs
        // sign-in rather than arming a doomed assertion.
        if (credentialRef.current && !credentialRef.current.valid) {
          setRetryStage("signin")
          return
        }
        if (!obsidionWallet) throw new Error("wallet not ready — try again in a moment")
        setBusyStage("passkey")
        let keys: OnboardingKeys
        try {
          keys = await reusePasskeyAccount(obsidionWallet, rec.l2Address)
        } catch (err) {
          if (err instanceof PasskeyMismatchError) {
            setInlineNotice(
              "That isn't the passkey this claim was started with — try again with the passkey you signed up with.",
            )
            return
          }
          if (err instanceof Error && err.name === "NotAllowedError") {
            setInlineNotice(
              "Couldn't find your passkey on this device — use the device you signed up on, or check status here.",
            )
            return
          }
          throw err
        }
        setObsidionAccount(keys.account)
        keysRef.current = keys
        addressRef.current = keys.account.getAddress().toString()
        recoveredRef.current = true
        await forcedTick(rec)
      } finally {
        retryInFlight.current = false
        setBusyStage(undefined)
      }
    }, "pending_retry")
  }

  /** Secondary: a forced detection tick (no sign half) settles what the chain and bundler know. */
  const checkPendingStatus = () => {
    // The pin is captured at click time — deps construction awaits network work, and a record
    // that became current meanwhile must not be driven by this stale click.
    const rec = getPendingStore().current()
    if (!rec) return
    return run(async () => {
      const outcome = await runDetectionTick(await buildWebDetectionDeps(config), {
        force: true,
        expectedRecord: { account: rec.account, nameHash: rec.nameHash },
      })
      if (routeSettledOutcome(outcome, rec)) return
      const latest = getPendingStore().get(rec.account)
      // Custody proven: the wizard can end — a reloaded tab enters on the record's identity.
      if (latest?.userOpHash !== undefined) {
        setPendingReason(undefined)
        if (keysRef.current && !recoveredRef.current) {
          setStep("email")
          return
        }
        enterWithRecordIdentity(latest)
        return
      }
      setNowMs(Date.now())
      setLastCheckedAt(Date.now())
    }, "check_pending")
  }

  /**
   * Abandon the open claim and start fresh. Refused while the op may still land — that record is
   * the only thing watching a name about to become the user's, so the step stays put and the status
   * check settles it instead.
   */
  const startOver = () =>
    run(async () => {
      if (!(await abandonPendingRegistration())) {
        throw new Error(`@${record?.tag ?? handle} may still be landing — check the status first.`)
      }
      steerToLanding()
    }, "start_over")

  // Background closes (the detection loop or a concurrent tick) land here; our own tick routes
  // first, and the step change clears the settle timer. `confirmed` covers needs_recovery too, so
  // without wizard keys the branch discriminates on identity presence — never a fabricated one.
  useEffect(() => {
    if (step !== "pending" || !record) return
    if (record.phase === "failed_taken" || record.phase === "failed_terminal") {
      steerToLanding()
      return
    }
    if (record.phase !== "confirmed") return
    if (keysRef.current && !recoveredRef.current) {
      setPendingReason(undefined)
      setStep("email")
      return
    }
    const timer = setTimeout(() => {
      const identity = loadWalletIdentity()
      if (identity && identity.handle === record.tag) go(next ?? "/")
      else go("/enter")
    }, CONFIRM_SETTLE_MS)
    return () => clearTimeout(timer)
  }, [step, record, navigate, next])

  // Coarse clock behind the urgency copy and the feedback line's relative timestamp.
  useEffect(() => {
    if (step !== "pending") return
    const timer = setInterval(() => setNowMs(Date.now()), URGENCY_TICK_MS)
    return () => clearInterval(timer)
  }, [step])

  const finishOnboarding = async () => {
    if (!keysRef.current) {
      throw new Error("onboarding state lost — start again")
    }
    // The sponsored setup tx is deferred: the first transaction-submitting flow batches the
    // subscription into its own tx (subscribeContext), recovering the claim witness from the
    // Registry's NameClaimed log. The claim cache is written from that same log once confirmation
    // is observed — never from the signer's response here, which on a 409 retry can be a reissue
    // that differs from the on-chain artifact. The identity record is what lets the
    // wallet routes through (App.tsx gate); until the Registry confirms it is marked pending so
    // tag surfaces render claiming-in-progress.
    const record = oxideAccountRef.current ? getPendingStore().get(oxideAccountRef.current) : null
    const stillPending = record !== null && record.phase !== "confirmed"
    fireEvent("onboarding_completed", {
      total_duration_ms: Math.round(performance.now() - startedAtRef.current),
    })
    saveWalletIdentity({
      handle,
      address: addressRef.current!,
      claimedAt: Date.now(),
      ...(stillPending ? { pending: true } : {}),
    })
    go(next ?? "/")
  }

  // The whole pending surface pins the record's tag; the typed/route handle is only a fallback.
  const pendingTag = record?.tag ?? handle
  const wrongChain = record !== null && record.l1ChainId !== config.l1ChainId
  const openPending =
    record !== null && (record.phase === "submitted" || record.phase === "claiming")
  const custodyHeld =
    openPending && (record.userOpHash !== undefined || record.attempt !== undefined)
  const pendingUrgent = openPending && nowMs - record.startTime > PENDING_URGENCY_MS
  // CTA prominence follows record state, like the detection cadence: a healthy in-flight record
  // gets the status check, not a retry that would visibly do nothing.
  const showRetry = openPending && retryWarranted(record, nowMs)
  const pendingBody = (() => {
    if (wrongChain) {
      return "This claim was started on a different network. Open the wallet on that network to finish it."
    }
    if (pendingReason === "needs_signin") {
      const base =
        "Your session expired before the claim could be submitted. Sign in again to finish claiming your tag — your progress is saved."
      return pendingUrgent
        ? `${base} It's been a few minutes — retry below to push it through.`
        : base
    }
    if (pendingUrgent) {
      return `@${pendingTag} has been waiting longer than expected — retry below to give it another push. Nothing is lost.`
    }
    return "Your claim is still being submitted. This can take a moment — nothing is lost, and you can check again any time."
  })()
  const checkFeedback = (() => {
    if (lastCheckedAt === undefined || record === null) return null
    const minutes = Math.floor((nowMs - lastCheckedAt) / 60_000)
    const rel = minutes < 1 ? "just now" : `${minutes}m ago`
    if (record.receiptConfirmedAt !== undefined) {
      return `Checked ${rel} — your claim is being confirmed on-chain`
    }
    if (record.userOpHash !== undefined) return `Checked ${rel} — submitted — confirming…`
    return `Checked ${rel} — still waiting`
  })()
  const retryTitle = (() => {
    if (busy && busyStage) return BUSY_LABELS[busyStage]
    if (keysRef.current) return `Retry claiming @${pendingTag}`
    return retryStage === "passkey" ? "Use your passkey to finish" : "Sign in and retry"
  })()
  const pendingLinkStyle = {
    background: "none",
    border: "none",
    color: "var(--text-secondary)",
    cursor: "pointer",
    fontSize: 13,
  } as const

  return (
    <>
      {!asked && (
        <AnalyticsConsentModal
          onChoose={(granted) => {
            void setConsent(granted)
            void setAsked(true)
          }}
        />
      )}
      {/* Where a retracted identity lands: without this the lost name reads as a first-ever visit. */}
      {step === "landing" && <LostRegistrationNoticeCard />}
      {step === "landing" && (
        <LandingStep
          handle={routeHandle}
          busy={busy}
          onSignIn={signIn}
          onEnter={() => go("/enter")}
          onCancel={() => signInAbort.current?.abort()}
        />
      )}
      {step === "passkey" && (
        <PasskeyStep
          handle={handle}
          busy={busy}
          onCreate={createAndClaim}
          onReuse={reuseAndClaim}
        />
      )}
      {step === "email" && (
        <EmailStep
          handle={handle}
          busy={busy}
          // Email capture has no backend yet — both CTAs advance identically.
          // Wire it to a waitlist endpoint or drop the step before launch.
          onSubmit={() => {
            fireEvent("onboarding_email_step", { action: "submitted" })
            run(finishOnboarding, "finish")
          }}
          onSkip={() => {
            fireEvent("onboarding_email_step", { action: "skipped" })
            run(finishOnboarding, "finish")
          }}
        />
      )}
      {step === "pending" && (
        <Card>
          <div style={{ display: "flex", flexDirection: "column", gap: 16, padding: "8px 4px" }}>
            <span style={{ fontWeight: 700 }}>Claiming @{pendingTag}…</span>
            <span style={{ color: "var(--text-secondary)", fontSize: 14 }}>{pendingBody}</span>
            {inlineNotice && (
              <span style={{ color: "var(--text-secondary)", fontSize: 13 }}>{inlineNotice}</span>
            )}
            {checkFeedback && (
              <span style={{ color: "var(--text-secondary)", fontSize: 13 }}>{checkFeedback}</span>
            )}
            {openPending && !wrongChain && showRetry && (
              <>
                <PrimaryGradientButton title={retryTitle} isDisabled={busy} onClick={retryClaim} />
                <button
                  type="button"
                  onClick={checkPendingStatus}
                  disabled={busy}
                  style={pendingLinkStyle}
                >
                  Check status
                </button>
              </>
            )}
            {openPending && !wrongChain && !showRetry && (
              <PrimaryGradientButton
                title="Check status"
                isDisabled={busy}
                onClick={checkPendingStatus}
              />
            )}
            {busy && busyStage === "signin" && (
              <button
                type="button"
                onClick={() => signInAbort.current?.abort()}
                style={pendingLinkStyle}
              >
                Cancel sign-in
              </button>
            )}
            {/* Withheld (not offered-then-refused) while custody means the op may still land. */}
            {openPending && !custodyHeld && (
              <button type="button" onClick={startOver} disabled={busy} style={pendingLinkStyle}>
                Start over
              </button>
            )}
            {custodyHeld && (
              <span style={{ color: "var(--text-secondary)", fontSize: 13 }}>
                Start over isn't available while your earlier submission may still land.
              </span>
            )}
          </div>
        </Card>
      )}
    </>
  )
}
