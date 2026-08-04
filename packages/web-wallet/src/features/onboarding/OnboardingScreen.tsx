import { useRef, useState } from "react"
import { useNavigate, useParams } from "react-router-dom"
import {
  NameClaimStore,
  useAccountContext,
  useAztecContext,
  type XSessionCredential,
} from "@obsidion/front-core"
import { AUTH_TYPE } from "@obsidion/sdk"
import { Toast } from "@obsidion/web-ds"
import { getConfig } from "../../config/env"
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

  const createAndClaim = () =>
    run(async () => {
      // Fresh passkey account — same front-core path as mobile.
      const account = await createAccount(false, AUTH_TYPE.WEB_AUTHN, () => {}, handle)
      const keys = await collectOnboardingKeys(account)
      keysRef.current = keys
      addressRef.current = account.getAddress().toString()
      claimRef.current = await claimTag(handle, keys, config, credentialRef.current)
      setStep("email")
    })

  const reuseAndClaim = () =>
    run(async () => {
      if (!obsidionWallet) throw new Error("wallet not ready — try again in a moment")
      const keys = await reusePasskeyAccount(obsidionWallet)
      setObsidionAccount(keys.account)
      keysRef.current = keys
      addressRef.current = keys.account.getAddress().toString()
      claimRef.current = await claimTag(handle, keys, config, credentialRef.current)
      setStep("email")
    })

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
    saveWalletIdentity({ handle, address: addressRef.current!, claimedAt: Date.now() })
    navigate(next ?? "/")
  }

  return (
    <>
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
          onSubmit={() => run(finishOnboarding)}
          onSkip={() => run(finishOnboarding)}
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
