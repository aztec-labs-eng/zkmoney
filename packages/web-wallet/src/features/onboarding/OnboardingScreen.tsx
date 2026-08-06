import { useEffect, useRef, useState } from "react"
import { useNavigate, useParams } from "react-router-dom"
import {
  useAccountContext,
  useAztecContext,
  useConfigValue,
  type NameClaimResponse,
  type XSessionCredential,
} from "@obsidion/front-core"
import { AUTH_TYPE } from "@obsidion/sdk"
import { Card, PrimaryGradientButton } from "@obsidion/web-ds"
import { getConfig } from "../../config/env"
import { fireEvent, lapTimer } from "../../lib/analytics"
import { useAsyncAction, useNextRoute } from "../../ui/hooks"
import { saveWalletIdentity } from "../identity/walletIdentity"
import {
  claimTag,
  collectOnboardingKeys,
  getClaimStatus,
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

/**
 * Claim wizard (/claim/:handle?). Step order follows the key-derivation chain:
 * the X session gates the NameClaim, but the passkey must exist BEFORE the
 * claim — the claimed OxideAccount is CREATE2-derived from the bootstrap key,
 * which derives from the passkey's PRF (docs/01 §1, docs/10 §1). An
 * already-claimed handle short-circuits to /enter.
 *
 * The claim returns as soon as the bundler holds the op, and the wizard ends
 * there: the L2 subscription rides the account's first sponsored batch, so no
 * setup step depends on this session. An open durable record enters at the
 * pending step — the surface that carries the manual status check and the
 * start-over.
 */
export function OnboardingScreen() {
  const { handle: routeHandle } = useParams()
  const navigate = useNavigate()
  const config = getConfig()
  const { obsidionWallet } = useAztecContext()
  const { createAccount, setObsidionAccount } = useAccountContext()
  const next = useNextRoute()

  // Any open record lands on the pending step, whether or not its op reached the bundler: the tag
  // is unconfirmed either way, and this step is the only place web offers the status check and the
  // start-over. It is also where the tag surfaces link back to. Sponsored account setup is deferred
  // to the first sponsored batch (subscribeContext), so there is no L2 step to resume.
  const [openRecord] = useState(() => getPendingStore().current())
  const [step, setStep] = useState<Step>(() => (openRecord ? "pending" : "landing"))
  const [handle, setHandle] = useState(routeHandle ?? openRecord?.tag ?? "")
  const [pendingReason, setPendingReason] = useState<"ambiguous" | "needs_signin">()
  const { busy, run } = useAsyncAction()
  const addressRef = useRef<string | undefined>(undefined)
  // The claim/FPC steps run after the account exists — thread the derived key
  // material + the account-service claim between them.
  const keysRef = useRef<OnboardingKeys | undefined>(undefined)
  const claimRef = useRef<NameClaimResponse | undefined>(undefined)
  // Survives a reload from the durable record, so the pending step's status check still knows
  // which account it is watching.
  const oxideAccountRef = useRef<string | undefined>(openRecord?.account)
  // The X session credential gates every account-service call in this burst. Deliberately a ref and
  // never persisted: it dies with the tab, so the wallet carries no live link to a social account.
  const credentialRef = useRef<XSessionCredential | undefined>(undefined)

  // Lets the user abandon an X sign-in: COOP hides the popup once it navigates to x.com, so an
  // abandoned consent page is otherwise only caught by the 5-minute timeout.
  const signInAbort = useRef<AbortController | undefined>(undefined)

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
      if (status === "claimed") navigate(`/enter?handle=${encodeURIComponent(session.handle)}`)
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

  /** Ambiguous submission: a forced detection tick settles whether the bundler holds the op. */
  const checkPendingStatus = () =>
    run(async () => {
      const outcome = await runDetectionTick(await buildWebDetectionDeps(config), { force: true })
      if (outcome === "taken" || outcome === "failed") {
        setStep("landing")
        throw new Error(`@${handle} could not be claimed — pick another tag`)
      }
      if (outcome === "needs_recovery") {
        navigate("/enter")
        return
      }
      const record = oxideAccountRef.current
        ? getPendingStore().get(oxideAccountRef.current)
        : null
      // A concurrent tick may have closed the record confirmed without ever promoting a hash.
      if (outcome === "confirmed" || record?.phase === "confirmed" || record?.userOpHash) {
        setPendingReason(undefined)
        if (keysRef.current) {
          setStep("email")
          return
        }
        // Reloaded tab: the in-memory keys are gone, but the record carries the identity and
        // there is no L2 step left to run — enter the wallet directly.
        if (record) {
          saveWalletIdentity({
            handle: record.tag,
            address: record.l2Address,
            claimedAt: Date.now(),
            ...(record.phase !== "confirmed" ? { pending: true } : {}),
          })
          navigate("/")
        }
      }
    }, "check_pending")

  /**
   * Abandon the open claim and start fresh. Refused while the op may still land — that record is
   * the only thing watching a name about to become the user's, so the step stays put and the status
   * check settles it instead.
   */
  const startOver = () =>
    run(async () => {
      if (!(await abandonPendingRegistration())) {
        throw new Error(
          `@${handle} may still be landing — check the status first. Once it settles you can claim a different tag.`,
        )
      }
      setStep("landing")
    }, "start_over")

  /** Expired session: a fresh sign-in re-runs the claim (the in-window NameClaim replays free). */
  const signInAndRetry = () =>
    run(async () => {
      if (!keysRef.current) throw new Error("onboarding state lost — start again")
      signInAbort.current = new AbortController()
      const session = await signInWithX(handle, config, signInAbort.current.signal)
      credentialRef.current = session.credential
      applyClaimOutcome(await claimWithAnalytics(keysRef.current))
    }, "signin_retry")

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
    navigate(next ?? "/")
  }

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
          onEnter={() => navigate("/enter", { state: { next } })}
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
            <span style={{ fontWeight: 700 }}>Claiming @{handle}…</span>
            <span style={{ color: "var(--text-secondary)", fontSize: 14 }}>
              {pendingReason === "needs_signin"
                ? "Your session expired before the claim could be submitted. Sign in again to finish claiming your tag — your progress is saved."
                : "Your claim is still being submitted. This can take a moment — nothing is lost, and you can check again any time."}
            </span>
            {/* signInAndRetry re-runs the claim from the in-memory keys, so it is only offered
                while this tab still holds them; a reloaded tab checks status or starts over. */}
            <PrimaryGradientButton
              title={
                pendingReason === "needs_signin" && keysRef.current ? "Sign in to finish" : "Check status"
              }
              isDisabled={busy}
              onClick={
                pendingReason === "needs_signin" && keysRef.current ? signInAndRetry : checkPendingStatus
              }
            />
            {/* Closing the record is the point: a claim whose op never reached the bundler has no
                driver left on web, and while it stays open every tag surface (the deposit gate
                included) stays shut. A record whose op may still land keeps its watcher — the
                status check above is the only honest move until it settles. */}
            <button
              type="button"
              onClick={startOver}
              disabled={busy}
              style={{
                background: "none",
                border: "none",
                color: "var(--text-secondary)",
                cursor: "pointer",
                fontSize: 13,
              }}
            >
              Claim a different tag instead
            </button>
          </div>
        </Card>
      )}
    </>
  )
}
