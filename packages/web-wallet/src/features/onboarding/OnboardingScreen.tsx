import { useEffect, useRef, useState } from "react"
import { useNavigate, useParams } from "react-router-dom"
import {
  NameClaimStore,
  useAccountContext,
  useAztecContext,
  useConfigValue,
  type XSessionCredential,
} from "@obsidion/front-core"
import { AUTH_TYPE } from "@obsidion/sdk"
import { Toast } from "@obsidion/web-ds"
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
  type OnboardingKeys,
} from "./oxideOnboarding"
import { savePendingAccountSetup } from "./pendingSetup"
import { AnalyticsConsentModal } from "./AnalyticsConsentModal"
import { EmailStep } from "./steps/EmailStep"
import { LandingStep } from "./steps/LandingStep"
import { PasskeyStep } from "./steps/PasskeyStep"

type Step = "landing" | "passkey" | "email"

/**
 * Claim wizard (/claim/:handle?). Step order follows the key-derivation chain:
 * the X session gates the NameClaim, but the passkey must exist BEFORE the
 * claim — the claimed OxideAccount is CREATE2-derived from the bootstrap key,
 * which derives from the passkey's PRF (docs/01 §1, docs/10 §1). An
 * already-claimed handle short-circuits to /enter.
 */
export function OnboardingScreen() {
  const { handle: routeHandle } = useParams()
  const navigate = useNavigate()
  const config = getConfig()
  const { obsidionWallet } = useAztecContext()
  const { createAccount, setObsidionAccount } = useAccountContext()
  const next = useNextRoute()

  const [step, setStep] = useState<Step>("landing")
  const [handle, setHandle] = useState(routeHandle ?? "")
  const { busy, error, setError, run } = useAsyncAction()
  const addressRef = useRef<string | undefined>(undefined)
  // The claim/FPC steps run after the account exists — thread the derived key
  // material + the account-service claim between them.
  const keysRef = useRef<OnboardingKeys | undefined>(undefined)
  const claimRef = useRef<Awaited<ReturnType<typeof claimTag>> | undefined>(undefined)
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
    ).then((claim) => {
      fireEvent("onboarding_tag_claimed", { duration_ms: elapsed() })
      return claim
    })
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
      claimRef.current = await claimWithAnalytics(keys)
      setStep("email")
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
      claimRef.current = await claimWithAnalytics(keys)
      setStep("email")
    }, "reuse_account")

  const finishOnboarding = async () => {
    if (!keysRef.current || !claimRef.current) {
      throw new Error("onboarding state lost — start again")
    }
    // The sponsored setup tx is deferred: the first transaction-submitting flow batches the
    // subscription into its own tx (subscribeContext). Caching the artifacts saves that flow an L1
    // log scan; it is not the only copy — the Registry logged them. The identity record is what
    // lets the wallet routes through (App.tsx gate).
    await NameClaimStore.get().put({
      address: addressRef.current!,
      handle,
      signature: claimRef.current.signature,
      nonce: claimRef.current.nonce,
      deadline: claimRef.current.deadline,
    })
    fireEvent("onboarding_completed", {
      total_duration_ms: Math.round(performance.now() - startedAtRef.current),
    })
    saveWalletIdentity({ handle, address: addressRef.current!, claimedAt: Date.now() })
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
      {error && (
        <div style={{ position: "fixed", bottom: 28, left: "50%", transform: "translateX(-50%)" }}>
          <Toast kind="error" message={error} onDismiss={() => setError(undefined)} />
        </div>
      )}
    </>
  )
}
