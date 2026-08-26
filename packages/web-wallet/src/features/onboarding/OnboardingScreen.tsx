import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react"
import { useLocation, useNavigate, useParams } from "react-router-dom"
import {
  isRegistrationEscalated,
  useAccountContext,
  useAztecContext,
  useConfigValue,
  type OxideResumeOutcome,
  type PendingRegistrationRecord,
  type XSessionCredential,
} from "@obsidion/front-core"
import { AUTH_TYPE } from "@obsidion/sdk"
import { PrimaryGradientButton } from "@obsidion/web-ds"
import { getConfig } from "../../config/env"
import { mockOnboarding } from "../../dev/mockOnboarding"
import { failureCode, fireEvent, lapTimer } from "../../lib/analytics"
import { useAsyncAction, useNextRoute } from "../../ui/hooks"
import { loadWalletIdentity, saveWalletIdentity } from "../identity/walletIdentity"
import { peekClaimStash } from "../paylink/claimStash"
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
  hasCustody,
  runDetectionTick,
} from "./webRegistration"
import { AnalyticsConsentModal } from "./AnalyticsConsentModal"
import { InvitationChrome } from "./InvitationChrome"
import { LostRegistrationNoticeCard } from "./LostRegistrationNoticeCard"
import { OnboardingModal } from "./OnboardingModal"
import { InvitationStep, type InviteNotice } from "./steps/InvitationStep"
import { CreateAccountModal } from "./steps/CreateAccountModal"
import { AllSetModal, ClaimTagModal } from "./steps/ClaimTagModal"
import { OnboardingCarousel } from "./steps/OnboardingCarousel"

type Step = "invite" | "create" | "claim" | "allset" | "carousel" | "pending"

// Age past which a stuck claim warrants the retry lead and the urgency copy. Presentation only —
// the machine guards the claim budget.
const PENDING_URGENCY_MS = 5 * 60_000
const URGENCY_TICK_MS = 30_000
// A background confirm writes the identity moments after the record close — wait it out before
// discriminating on identity presence.
const CONFIRM_SETTLE_MS = 1_500
// How long the "All set!" card holds before the carousel takes over.
const ALL_SET_MS = 1_400

const BUSY_LABELS = {
  signin: "Waiting for X sign-in…",
  passkey: "Confirm your passkey…",
  checking: "Checking your claim…",
} as const

const subscribePendingStore = (onChange: () => void) => getPendingStore().onListChanged(onChange)

/** A fresh op could help: no custody bookmark, escalation, a failed receipt, or expiry-scale age. */
const retryWarranted = (record: PendingRegistrationRecord, nowMs: number): boolean =>
  !hasCustody(record) ||
  isRegistrationEscalated(record, nowMs) ||
  record.receiptFailedHash !== undefined ||
  nowMs - record.startTime > PENDING_URGENCY_MS

const passkeyErrorMessage = (err: unknown): string => {
  if (err instanceof Error && err.name === "NotAllowedError") {
    return "The passkey prompt was closed before it finished — nothing was created. Try again when you're ready."
  }
  return `Couldn't create your passkey${
    err instanceof Error ? ` — ${err.message}` : ""
  }. Try again.`
}

/**
 * Signup wizard (/claim/:handle?), ULT-667: a full-bleed invitation page with
 * the signup steps as modals over it — create account (passkey, then the
 * chained claim on the same spinner), "All set!", then the onboarding carousel
 * into Home. The passkey must exist BEFORE the claim — the claimed OxideAccount
 * is CREATE2-derived from the bootstrap key, which derives from the passkey's
 * PRF — but the claim itself needs no extra click. An already-claimed handle
 * surfaces on the invitation page with a log-in lead. A failed claim drops to
 * the claim-retry modal without minting a second passkey.
 *
 * The claim returns as soon as the bundler holds the op, and the wizard's
 * chain work ends there: the L2 subscription rides the account's first
 * sponsored batch, so no setup step depends on this session. The identity is
 * saved at that point — before the carousel — so closing the tab mid-carousel
 * just skips it. An open durable record enters at the pending step. Its
 * same-tag retry — a FORCED resume tick over the record, with sign-deps built
 * lazily (in-memory keys, or X sign-in + passkey reuse) — leads only when the
 * record says a fresh op could help (retryWarranted); a healthy in-flight
 * record leads with the status check instead. Start-over renders only while
 * abandonment can succeed.
 */
export function OnboardingScreen({
  embedded = false,
  inviteHeader,
}: {
  embedded?: boolean
  /** Landing-layout content above the invitation step (the /link paylink summary). */
  inviteHeader?: ReactNode
}) {
  const { handle: routeHandle } = useParams()
  const { pathname } = useLocation()
  const navigate = useNavigate()
  const config = getConfig()
  const { obsidionWallet } = useAztecContext()
  const { createAccount, setObsidionAccount } = useAccountContext()
  const next = useNextRoute()
  // Omit empty `next` so a direct /claim visit doesn't write `{ next: undefined }` into history.
  const go = (to: string) => navigate(to, { replace: true, ...(next ? { state: { next } } : {}) })
  // A stashed inbound paylink claims on Home (ClaimLinkModal), not on /link's split layout.
  const intoWallet = () => go(peekClaimStash() ? "/" : next ?? "/")

  // Any open record lands on the pending step, whether or not its op reached the bundler: the tag
  // is unconfirmed either way, and this step is where web offers the retry, the status check, and
  // the start-over. It is also where the tag surfaces link back to. Sponsored account setup is
  // deferred to the first sponsored batch (subscribeContext), so there is no L2 step to resume.
  // The snapshot only seeds the initial step/handle — the pending surface reads the live record.
  const [openRecord] = useState(() => getPendingStore().current())
  const [mock] = useState(mockOnboarding)
  const [step, setStep] = useState<Step>(() => mock?.step ?? (openRecord ? "pending" : "invite"))
  const [handle, setHandle] = useState(mock?.handle ?? routeHandle ?? openRecord?.tag ?? "")
  const [inviteBusy, setInviteBusy] = useState(false)
  const [inviteNotice, setInviteNotice] = useState<InviteNotice>()
  const [modalBusy, setModalBusy] = useState(mock?.busy ?? false)
  const [createBusyPhase, setCreateBusyPhase] = useState<"passkey" | "claim">("passkey")
  const [modalError, setModalError] = useState<string>()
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
  // The claim step runs after the account exists — thread the derived key material between them.
  const keysRef = useRef<OnboardingKeys | undefined>(undefined)
  // "Cancel sign-in" on a spinner stops WATCHING the in-flight op (WebAuthn and the claim POST have
  // no client-side abort): bumping the generation makes the settled op's UI routing a no-op.
  const opGen = useRef(0)
  // Survives a reload from the durable record, so the pending step still knows which account it
  // is watching — including after a terminal close makes the record invisible to current().
  const oxideAccountRef = useRef<string | undefined>(openRecord?.account)
  // The X session credential gates every account-service call in this burst. Deliberately a ref and
  // never persisted: it dies with the tab, so the wallet carries no live link to a social account.
  const credentialRef = useRef<XSessionCredential | undefined>(undefined)
  // Keys recovered via the pending step's passkey reuse end at the identity write, never the
  // all-set/carousel funnel — that funnel belongs to live signup sessions.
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

  // Consent lands at the end of signup, so every onboarding event above fires behind a closed
  // gate and never leaves the device. This marks the start of the measurable session — the
  // wallet — not the start of onboarding. `asked` only goes false→true, so it fires once.
  const { value: asked, setValue: setAsked } = useConfigValue("analyticsAsked")
  const { setValue: setConsent } = useConfigValue("analyticsConsent")
  // The consent prompt is the last thing between a finished signup and the wallet.
  const [consentPending, setConsentPending] = useState(false)
  const startedAtRef = useRef<number>(performance.now())
  useEffect(() => {
    if (!asked) return
    startedAtRef.current = performance.now()
    fireEvent("onboarding_started", { has_claim_link: !!routeHandle })
  }, [asked, routeHandle])

  const logIn = () => {
    const taken = inviteNotice?.kind === "taken" ? inviteNotice.handle : undefined
    go(taken ? `/enter?handle=${encodeURIComponent(taken)}` : "/enter")
  }

  /** "Unlock access": X sign-in, then the claim-status read gates create vs. already-claimed. */
  // ponytail: dev mock — spin briefly, then advance; no backend, no analytics.
  const mockAdvance = (to: Step) => {
    setModalBusy(true)
    setTimeout(() => {
      setModalBusy(false)
      setStep(to)
    }, 200000)
  }

  const unlockAccess = async (chosenHandle: string) => {
    if (mock) {
      setHandle(chosenHandle)
      setStep("create")
      return
    }
    setInviteNotice(undefined)
    setInviteBusy(true)
    try {
      signInAbort.current = new AbortController()
      const elapsed = lapTimer()
      const session = await signInWithX(chosenHandle, config, signInAbort.current.signal)
      credentialRef.current = session.credential
      setHandle(session.handle)
      const status = await getClaimStatus(session.handle)
      fireEvent("onboarding_signin_completed", { duration_ms: elapsed(), claim_status: status })
      if (status === "claimed") setInviteNotice({ kind: "taken", handle: session.handle })
      else if (keysRef.current) {
        // Cancelled-but-completed ceremony: keys are already in memory — claim without a second click.
        setCreateBusyPhase("claim")
        setModalBusy(true)
        setStep("create")
        void claimTagStep()
      } else setStep("create")
    } catch (err) {
      if (err instanceof Error && err.message === "X sign-in was cancelled") return
      fireEvent("action_failed", { action: "signin", code: failureCode(err) })
      setInviteNotice({
        kind: "error",
        message: `Couldn't verify that handle${
          err instanceof Error ? ` — ${err.message}` : ""
        }. Try again.`,
      })
    } finally {
      setInviteBusy(false)
    }
  }

  /**
   * "Create account": passkey ceremony + key derivation, then the claim on the
   * same spinner. A cancelled ceremony that completes anyway keeps its keys so
   * the next click claims without minting a second passkey. A failed claim drops
   * to ClaimTagModal so it can be retried independently.
   */
  const createAccountStep = async () => {
    setModalError(undefined)
    if (mock) {
      setCreateBusyPhase("claim")
      return mockAdvance("allset")
    }
    if (keysRef.current) {
      setCreateBusyPhase("claim")
      return claimTagStep()
    }
    const gen = ++opGen.current
    setCreateBusyPhase("passkey")
    setModalBusy(true)
    try {
      const elapsed = lapTimer()
      // Fresh passkey account — same front-core path as mobile.
      const account = await createAccount(false, AUTH_TYPE.WEB_AUTHN, () => {}, handle)
      const keys = await collectOnboardingKeys(account)
      keysRef.current = keys
      addressRef.current = account.getAddress().toString()
      if (gen !== opGen.current) return
      fireEvent("onboarding_account_created", { duration_ms: elapsed(), mode: "create" })
      setCreateBusyPhase("claim")
      applyClaimOutcome(await claimWithAnalytics(keys))
    } catch (err) {
      if (gen !== opGen.current) return
      if (keysRef.current) {
        fireEvent("action_failed", { action: "claim_tag", code: failureCode(err) })
        setModalError(
          `Couldn't claim your tag${err instanceof Error ? ` — ${err.message}` : ""}. Try again.`,
        )
        setStep("claim")
      } else {
        fireEvent("action_failed", { action: "create_account", code: failureCode(err) })
        setModalError(passkeyErrorMessage(err))
      }
    } finally {
      if (gen === opGen.current) {
        setModalBusy(false)
        setCreateBusyPhase("passkey")
      }
    }
  }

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

  /**
   * The signup is complete once the account-service holds the op: save the
   * identity NOW (before the carousel), so cancelling or closing anything from
   * here on cannot strand a claimed tag without a wallet identity.
   */
  const completeSignup = () => {
    const rec = oxideAccountRef.current ? getPendingStore().get(oxideAccountRef.current) : null
    const stillPending = rec !== null && rec.phase !== "confirmed"
    fireEvent("onboarding_completed", {
      total_duration_ms: Math.round(performance.now() - startedAtRef.current),
    })
    saveWalletIdentity({
      handle,
      address: addressRef.current!,
      claimedAt: Date.now(),
      ...(stillPending ? { pending: true } : {}),
    })
    setPendingReason(undefined)
    setStep("allset")
  }

  /** Route a claim outcome: custody completes the signup; pending is resumable, never failure copy. */
  const applyClaimOutcome = (outcome: ClaimTagOutcome) => {
    oxideAccountRef.current = outcome.oxideAccount
    if (outcome.kind === "custody") {
      completeSignup()
    } else {
      setPendingReason(outcome.reason)
      setStep("pending")
    }
  }

  /**
   * Claim retry. A cancel mid-flight only stops the spinner: the op has no
   * client-side abort, so a submission that lands anyway still routes to the
   * true outcome — the tag IS claimed, and hiding that would strand it.
   */
  const claimTagStep = async () => {
    setModalError(undefined)
    if (mock) return mockAdvance("allset")
    const keys = keysRef.current
    if (!keys) {
      setStep("create")
      return
    }
    const gen = ++opGen.current
    setModalBusy(true)
    try {
      applyClaimOutcome(await claimWithAnalytics(keys))
    } catch (err) {
      fireEvent("action_failed", { action: "claim_tag", code: failureCode(err) })
      if (gen !== opGen.current) return
      setModalError(
        `Couldn't claim your tag${err instanceof Error ? ` — ${err.message}` : ""}. Try again.`,
      )
      setStep("claim")
    } finally {
      if (gen === opGen.current) setModalBusy(false)
    }
  }

  const cancelModalOp = () => {
    opGen.current++
    setModalBusy(false)
    setCreateBusyPhase("passkey")
  }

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
    intoWallet()
  }

  /** Back to the invitation page, dropping a `/claim/:handle` pin so the input is editable. */
  const steerToInvite = (notice?: InviteNotice) => {
    setPendingReason(undefined)
    setRetryStage("signin")
    setInviteNotice(notice)
    setStep("invite")
    if (pathname.startsWith("/claim")) go("/claim")
  }

  const takenNotice = (tag: string): InviteNotice => ({ kind: "taken", handle: tag })
  const failedNotice: InviteNotice = {
    kind: "error",
    message: "The claim could not be completed. Unlock access to try again.",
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
      steerToInvite(outcome === "taken" ? takenNotice(pinned.tag) : failedNotice)
      return true
    }
    const latest = getPendingStore().get(pinned.account)
    if (outcome === "confirmed") {
      setPendingReason(undefined)
      if (keysRef.current && !recoveredRef.current) completeSignup()
      else enterWithRecordIdentity(latest ?? pinned)
      return true
    }
    if (latest?.phase === "failed_taken" || latest?.phase === "failed_terminal") {
      steerToInvite(latest.phase === "failed_taken" ? takenNotice(pinned.tag) : failedNotice)
      return true
    }
    if (latest?.phase === "confirmed") {
      setPendingReason(undefined)
      const identity = loadWalletIdentity()
      if (identity && identity.handle === latest.tag) intoWallet()
      else go("/enter")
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
      // retry only — the tag itself never leaves the device (it would pair with the device id).
      fireEvent("onboarding_signin_completed", { duration_ms: elapsed(), retry: true })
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
          completeSignup()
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
      steerToInvite()
    }, "start_over")

  // Background closes (the detection loop or a concurrent tick) land here; our own tick routes
  // first, and the step change clears the settle timer. `confirmed` covers needs_recovery too, so
  // without wizard keys the branch discriminates on identity presence — never a fabricated one.
  useEffect(() => {
    if (step !== "pending" || !record) return
    if (record.phase === "failed_taken" || record.phase === "failed_terminal") {
      steerToInvite(record.phase === "failed_taken" ? takenNotice(record.tag) : failedNotice)
      return
    }
    if (record.phase !== "confirmed") return
    if (keysRef.current && !recoveredRef.current) {
      completeSignup()
      return
    }
    const timer = setTimeout(() => {
      const identity = loadWalletIdentity()
      if (identity && identity.handle === record.tag) intoWallet()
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

  /**
   * The single exit from signup into the wallet. Consent is asked here and nowhere earlier: by
   * this point the account exists, so the question lands on someone who has finished rather than
   * over the page they arrived on. Everything the gate would have covered has already run, so a
   * grant here starts reporting from the wallet onward, not from onboarding.
   */
  const finishOnboarding = () => (asked ? intoWallet() : setConsentPending(true))

  // "All set!" holds briefly, then the carousel — except embedded surfaces (the /request pane),
  // which return straight to their flow instead of hijacking it with the carousel. Either way the
  // next thing after it is the exit above.
  useEffect(() => {
    if (step !== "allset") return
    const timer = setTimeout(() => {
      if (embedded) finishOnboarding()
      else setStep("carousel")
    }, ALL_SET_MS)
    return () => clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- finishOnboarding is stable per render
  }, [step, embedded, next, asked])

  // The whole pending surface pins the record's tag; the typed/route handle is only a fallback.
  const pendingTag = record?.tag ?? handle
  const wrongChain = record !== null && record.l1ChainId !== config.l1ChainId
  const openPending =
    record !== null && (record.phase === "submitted" || record.phase === "claiming")
  const custodyHeld = openPending && hasCustody(record)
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

  // Rendered beside every terminal step, including the carousel, which returns early.
  const consentModal = consentPending ? (
    <AnalyticsConsentModal
      onChoose={(granted) => {
        setConsentPending(false)
        void (async () => {
          await setConsent(granted)
          await setAsked(true)
          fireEvent("onboarding_started", { has_claim_link: !!routeHandle })
          intoWallet()
        })()
      }}
    />
  ) : null

  const modals = (
    <>
      {step === "create" && (
        <CreateAccountModal
          handle={handle}
          busy={modalBusy}
          busyPhase={createBusyPhase}
          error={modalError}
          onCreate={() => void createAccountStep()}
          onCancel={cancelModalOp}
          onClose={() => steerToInvite()}
        />
      )}
      {step === "claim" && (
        <ClaimTagModal
          handle={handle}
          busy={modalBusy}
          error={modalError}
          onClaim={() => void claimTagStep()}
          onCancel={cancelModalOp}
          onClose={() => steerToInvite()}
        />
      )}
      {step === "allset" && <AllSetModal />}
      {step === "pending" && (
        <OnboardingModal>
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
        </OnboardingModal>
      )}
    </>
  )

  // The invitation page stays as the backdrop behind every modal step.
  const invitation = (
    <>
      {step === "invite" && <LostRegistrationNoticeCard />}
      <InvitationStep
        initialHandle={routeHandle ?? openRecord?.tag ?? undefined}
        busy={inviteBusy}
        header={inviteHeader}
        notice={step === "invite" ? inviteNotice : undefined}
        onUnlock={(h) => void unlockAccess(h)}
        onLogIn={logIn}
        onCancelSignIn={() => signInAbort.current?.abort()}
      />
    </>
  )

  if (embedded) {
    return (
      <>
        {invitation}
        {modals}
        {consentModal}
      </>
    )
  }
  if (step === "carousel") {
    return (
      <InvitationChrome topBar={false}>
        <OnboardingCarousel handle={handle} onDone={finishOnboarding} />
        {consentModal}
      </InvitationChrome>
    )
  }
  return (
    <InvitationChrome>
      {invitation}
      {modals}
      {consentModal}
    </InvitationChrome>
  )
}
