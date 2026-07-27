import { useRef, useState } from "react"
import { useNavigate, useParams } from "react-router-dom"
import { useAccountContext, useAztecContext, useContractServiceContext } from "@obsidion/front-core"
import { AUTH_TYPE } from "@obsidion/sdk"
import { Toast } from "@obsidion/web-ds"
import { loadConfig } from "../../config/env"
import { saveWalletIdentity } from "../identity/walletIdentity"
import {
  claimTag,
  collectOnboardingKeys,
  connectFpc,
  getClaimStatus,
  reusePasskeyAccount,
  signInWithX,
  type FpcStage,
  type OnboardingKeys,
} from "./oxideOnboarding"
import { ConnectStep } from "./steps/ConnectStep"
import { EmailStep } from "./steps/EmailStep"
import { LandingStep } from "./steps/LandingStep"
import { NoReservationStep } from "./steps/NoReservationStep"
import { PasskeyStep } from "./steps/PasskeyStep"

const config = loadConfig()

type Step = "landing" | "no-reservation" | "passkey" | "email" | "connect"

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
  const { obsidionWallet } = useAztecContext()
  const { createAccount, setObsidionAccount } = useAccountContext()
  const { contractService } = useContractServiceContext()

  const [step, setStep] = useState<Step>("landing")
  const [handle, setHandle] = useState(routeHandle ?? "")
  const [busy, setBusy] = useState(false)
  const [fpcStage, setFpcStage] = useState<FpcStage>()
  const [error, setError] = useState<string>()
  const addressRef = useRef<string | undefined>(undefined)
  // The claim/FPC steps run after the account exists — thread the derived key
  // material + the account-service claim between them.
  const keysRef = useRef<OnboardingKeys | undefined>(undefined)
  const claimRef = useRef<Awaited<ReturnType<typeof claimTag>> | undefined>(undefined)

  const run = async (fn: () => Promise<void>) => {
    setBusy(true)
    setError(undefined)
    try {
      await fn()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const signIn = (chosenHandle: string) =>
    run(async () => {
      const session = signInWithX(chosenHandle)
      setHandle(session.handle)
      const status = await getClaimStatus(session.handle, config)
      if (status === "none") setStep("no-reservation")
      else if (status === "claimed") navigate(`/enter?handle=${encodeURIComponent(session.handle)}`)
      else setStep("passkey")
    })

  const createAndClaim = () =>
    run(async () => {
      // Fresh passkey account — same front-core path as mobile.
      const account = await createAccount(false, AUTH_TYPE.WEB_AUTHN, () => {}, handle)
      const keys = await collectOnboardingKeys(account)
      keysRef.current = keys
      addressRef.current = account.getAddress().toString()
      claimRef.current = await claimTag(handle, keys, config)
      setStep("email")
    })

  const reuseAndClaim = () =>
    run(async () => {
      if (!obsidionWallet) throw new Error("wallet not ready — try again in a moment")
      const keys = await reusePasskeyAccount(obsidionWallet)
      setObsidionAccount(keys.account)
      keysRef.current = keys
      addressRef.current = keys.account.getAddress().toString()
      claimRef.current = await claimTag(handle, keys, config)
      setStep("email")
    })

  const finishOnboarding = async () => {
    if (!obsidionWallet || !contractService || !keysRef.current || !claimRef.current) {
      throw new Error("onboarding state lost — start again")
    }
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
    // The identity record is what lets the wallet routes through (App.tsx gate).
    saveWalletIdentity({ handle, address: addressRef.current!, claimedAt: Date.now() })
    navigate("/")
  }

  return (
    <>
      {step === "landing" && (
        <LandingStep
          handle={routeHandle}
          busy={busy}
          onSignIn={signIn}
          onEnter={() => navigate("/enter")}
        />
      )}
      {step === "no-reservation" && (
        <NoReservationStep handle={handle} onRetry={() => setStep("landing")} />
      )}
      {step === "passkey" && (
        <PasskeyStep handle={handle} busy={busy} onCreate={createAndClaim} onReuse={reuseAndClaim} />
      )}
      {step === "email" && (
        <EmailStep
          handle={handle}
          busy={busy}
          onSubmit={() =>
            // Email capture rides the waitlist backend — not wired on sandbox.
            run(finishOnboarding)
          }
          onSkip={() => run(finishOnboarding)}
        />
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
