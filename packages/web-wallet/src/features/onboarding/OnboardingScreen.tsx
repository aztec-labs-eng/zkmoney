import { useRef, useState } from "react"
import { useNavigate, useParams } from "react-router-dom"
import {
  useAccountContext,
  useAztecContext,
  useContractServiceContext,
  type NameClaimResponse,
  type XSessionCredential,
} from "@obsidion/front-core"
import { AUTH_TYPE } from "@obsidion/sdk"
import { Card, PrimaryGradientButton, Toast } from "@obsidion/web-ds"
import { getConfig } from "../../config/env"
import { useAsyncAction } from "../../ui/hooks"
import { loadOnboardedIdentity, saveWalletIdentity } from "../identity/walletIdentity"
import {
  claimTag,
  collectOnboardingKeys,
  connectFpc,
  getClaimStatus,
  reusePasskeyAccount,
  signInWithX,
  type ClaimTagOutcome,
  type FpcStage,
  type OnboardingKeys,
} from "./oxideOnboarding"
import {
  buildWebDetectionDeps,
  completeL2Setup,
  getPendingStore,
  pendingL2SetupRecord,
  pendingNoCustodyRecord,
  runDetectionTick,
} from "./webRegistration"
import { ConnectStep } from "./steps/ConnectStep"
import { EmailStep } from "./steps/EmailStep"
import { LandingStep } from "./steps/LandingStep"
import { PasskeyStep } from "./steps/PasskeyStep"

type Step = "landing" | "passkey" | "email" | "connect" | "pending" | "finish-setup"

/**
 * Claim wizard (/claim/:handle?). Step order follows the key-derivation chain:
 * the X session gates the NameClaim, but the passkey must exist BEFORE the
 * claim — the claimed OxideAccount is CREATE2-derived from the bootstrap key,
 * which derives from the passkey's PRF (docs/01 §1, docs/10 §1). An
 * already-claimed handle short-circuits to /enter.
 *
 * Under the optimistic flag the claim returns as soon as the bundler holds the
 * op; the L2 step (ClaimFPC) is custody-gated — it never runs on an ambiguous
 * submission, whose record and claim the resume machinery carries instead. A
 * reload before the L2 step lands on the finish-setup step, discovered from the
 * durable record.
 */
export function OnboardingScreen() {
  const { handle: routeHandle } = useParams()
  const navigate = useNavigate()
  const config = getConfig()
  const { obsidionWallet } = useAztecContext()
  const { createAccount, setObsidionAccount } = useAccountContext()
  const { contractService } = useContractServiceContext()

  // A durable record still owing its L2 step (e.g. a reload between the claim and ClaimFPC)
  // takes precedence over a fresh landing — the preserved claim is completable, a new claim
  // would burn budget. A record without custody instead lands on the pending step: its op may
  // never have reached the bundler, so the L2 step must not run on it.
  const [step, setStep] = useState<Step>(() => {
    if (loadOnboardedIdentity()) return "landing"
    if (pendingL2SetupRecord()) return "finish-setup"
    return pendingNoCustodyRecord() ? "pending" : "landing"
  })
  const [handle, setHandle] = useState(
    routeHandle ?? (!loadOnboardedIdentity() ? (pendingNoCustodyRecord()?.tag ?? "") : ""),
  )
  const [fpcStage, setFpcStage] = useState<FpcStage>()
  const [pendingReason, setPendingReason] = useState<"ambiguous" | "needs_signin">()
  const { busy, error, setError, run } = useAsyncAction()
  const addressRef = useRef<string | undefined>(undefined)
  // The claim/FPC steps run after the account exists — thread the derived key
  // material + the account-service claim between them.
  const keysRef = useRef<OnboardingKeys | undefined>(undefined)
  const claimRef = useRef<NameClaimResponse | undefined>(undefined)
  // Survives a reload from the durable record, so the pending step's status check still knows
  // which account it is watching.
  const oxideAccountRef = useRef<string | undefined>(pendingNoCustodyRecord()?.account)
  // The X session credential gates every account-service call in this burst. Deliberately a ref and
  // never persisted: it dies with the tab, so the wallet carries no live link to a social account.
  const credentialRef = useRef<XSessionCredential | undefined>(undefined)

  // Lets the user abandon an X sign-in: COOP hides the popup once it navigates to x.com, so an
  // abandoned consent page is otherwise only caught by the 5-minute timeout.
  const signInAbort = useRef<AbortController | undefined>(undefined)

  const signIn = (chosenHandle: string) =>
    run(async () => {
      signInAbort.current = new AbortController()
      const session = await signInWithX(chosenHandle, config, signInAbort.current.signal)
      credentialRef.current = session.credential
      setHandle(session.handle)
      const status = await getClaimStatus(session.handle, config)
      if (status === "claimed") navigate(`/enter?handle=${encodeURIComponent(session.handle)}`)
      else setStep("passkey")
    })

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
      // Fresh passkey account — same front-core path as mobile.
      const account = await createAccount(false, AUTH_TYPE.WEB_AUTHN, () => {}, handle)
      const keys = await collectOnboardingKeys(account)
      keysRef.current = keys
      addressRef.current = account.getAddress().toString()
      applyClaimOutcome(await claimTag(handle, keys, config, credentialRef.current))
    })

  const reuseAndClaim = () =>
    run(async () => {
      if (!obsidionWallet) throw new Error("wallet not ready — try again in a moment")
      const keys = await reusePasskeyAccount(obsidionWallet)
      setObsidionAccount(keys.account)
      keysRef.current = keys
      addressRef.current = keys.account.getAddress().toString()
      applyClaimOutcome(await claimTag(handle, keys, config, credentialRef.current))
    })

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
        setStep(keysRef.current ? "email" : "finish-setup")
      }
    })

  /** Expired session: a fresh sign-in re-runs the claim (the in-window NameClaim replays free). */
  const signInAndRetry = () =>
    run(async () => {
      if (!keysRef.current) throw new Error("onboarding state lost — start again")
      signInAbort.current = new AbortController()
      const session = await signInWithX(handle, config, signInAbort.current.signal)
      credentialRef.current = session.credential
      applyClaimOutcome(await claimTag(handle, keysRef.current, config, credentialRef.current))
    })

  const finishOnboarding = async () => {
    if (!obsidionWallet || !contractService || !keysRef.current || !claimRef.current) {
      throw new Error("onboarding state lost — start again")
    }
    // ClaimFPC's subscription is one per account ever: a reclaim on an account that already
    // subscribed must skip the L2 step or the replay nullifier reverts every attempt.
    const existing = oxideAccountRef.current
      ? getPendingStore().get(oxideAccountRef.current)
      : null
    if (existing?.l2SetupComplete !== true) {
      setStep("connect")
      await connectFpc(
        {
          wallet: obsidionWallet,
          handle,
          keys: keysRef.current,
          claim: claimRef.current,
          config,
          contractService,
        },
        setFpcStage,
      )
      if (oxideAccountRef.current) await completeL2Setup(oxideAccountRef.current)
    }
    // The identity record is what lets the wallet routes through (App.tsx gate). Until the
    // Registry confirms, it is marked pending so tag surfaces render claiming-in-progress.
    const record = oxideAccountRef.current ? getPendingStore().get(oxideAccountRef.current) : null
    const stillPending = record !== null && record.phase !== "confirmed"
    saveWalletIdentity({
      handle,
      address: addressRef.current!,
      claimedAt: Date.now(),
      ...(stillPending ? { pending: true } : {}),
    })
    navigate("/")
  }

  /** Reload recovery: complete the L2 step from the durable record's preserved claim. */
  const finishPendingSetup = () =>
    run(async () => {
      const record = pendingL2SetupRecord()
      if (!record?.claim) {
        setStep("landing")
        throw new Error("nothing left to finish — start a new claim")
      }
      if (!obsidionWallet || !contractService) {
        throw new Error("wallet not ready — try again in a moment")
      }
      const keys = await reusePasskeyAccount(obsidionWallet)
      setObsidionAccount(keys.account)
      if (keys.account.getAddress().toString().toLowerCase() !== record.l2Address.toLowerCase()) {
        throw new Error("this passkey does not match the pending claim")
      }
      setStep("connect")
      await connectFpc(
        {
          wallet: obsidionWallet,
          handle: record.tag,
          keys,
          claim: record.claim,
          config,
          contractService,
        },
        setFpcStage,
      )
      await completeL2Setup(record.account)
      saveWalletIdentity({
        handle: record.tag,
        address: record.l2Address,
        claimedAt: Date.now(),
        ...(record.phase !== "confirmed" ? { pending: true } : {}),
      })
      navigate("/")
    })

  const pendingSetup = step === "finish-setup" ? pendingL2SetupRecord() : null

  return (
    <>
      {step === "landing" && (
        <LandingStep
          handle={routeHandle}
          busy={busy}
          onSignIn={signIn}
          onEnter={() => navigate("/enter")}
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
          onSubmit={() => run(finishOnboarding)}
          onSkip={() => run(finishOnboarding)}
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
            <button
              type="button"
              onClick={() => setStep("landing")}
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
      {step === "finish-setup" && (
        <Card>
          <div style={{ display: "flex", flexDirection: "column", gap: 16, padding: "8px 4px" }}>
            <span style={{ fontWeight: 700 }}>
              Finish setting up {pendingSetup ? `@${pendingSetup.tag}` : "your account"}
            </span>
            <span style={{ color: "var(--text-secondary)", fontSize: 14 }}>
              Your tag claim went through, but the account setup was interrupted. Unlock with your
              passkey to finish — no new claim is needed.
            </span>
            <PrimaryGradientButton title="Unlock and finish" isDisabled={busy} onClick={finishPendingSetup} />
            <button
              type="button"
              onClick={() => setStep("landing")}
              style={{
                background: "none",
                border: "none",
                color: "var(--text-secondary)",
                cursor: "pointer",
                fontSize: 13,
              }}
            >
              Start over instead
            </button>
          </div>
        </Card>
      )}
      {step === "connect" && <ConnectStep stage={fpcStage} />}
      {error && (
        <div style={{ position: "fixed", bottom: 24, left: 16, right: 16 }}>
          <Toast kind="error" message={error} onDismiss={() => setError(undefined)} />
        </div>
      )}
    </>
  )
}
