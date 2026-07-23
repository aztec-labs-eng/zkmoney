import { useMemo, useRef, useState } from "react"
import { useNavigate, useParams } from "react-router-dom"
import { useAztecContext } from "@obsidion/front-core"
import { Toast } from "@obsidion/web-ds"
import { saveWalletIdentity } from "../identity/walletIdentity"
import type { FpcStage, OnboardingGateway } from "./gateway"
import { createOnboardingGateway } from "./realGateway"
import { ConnectStep } from "./steps/ConnectStep"
import { EmailStep } from "./steps/EmailStep"
import { LandingStep } from "./steps/LandingStep"
import { NoReservationStep } from "./steps/NoReservationStep"
import { PasskeyStep } from "./steps/PasskeyStep"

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
  const walletRef = useRef(obsidionWallet)
  walletRef.current = obsidionWallet
  const gateway: OnboardingGateway = useMemo(
    () => createOnboardingGateway(() => walletRef.current),
    [],
  )

  const [step, setStep] = useState<Step>("landing")
  const [handle, setHandle] = useState(routeHandle ?? "")
  const [busy, setBusy] = useState(false)
  const [fpcStage, setFpcStage] = useState<FpcStage>()
  const [error, setError] = useState<string>()
  const addressRef = useRef<string | undefined>(undefined)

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
      const session = await gateway.signInWithX(chosenHandle)
      setHandle(session.handle)
      const status = await gateway.getClaimStatus(session.handle)
      if (status === "none") setStep("no-reservation")
      else if (status === "claimed") navigate(`/enter?handle=${encodeURIComponent(session.handle)}`)
      else setStep("passkey")
    })

  const createAndClaim = () =>
    run(async () => {
      const { address } = await gateway.createPasskeyAccount(handle)
      addressRef.current = address
      await gateway.claimTag(handle)
      setStep("email")
    })

  const reuseAndClaim = () =>
    run(async () => {
      const { address } = await gateway.reusePasskeyAccount()
      addressRef.current = address
      await gateway.claimTag(handle)
      setStep("email")
    })

  const finishOnboarding = async () => {
    setStep("connect")
    await gateway.connectFpc(handle, setFpcStage)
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
          onSubmit={(email) =>
            run(async () => {
              await gateway.submitEmail(email)
              await finishOnboarding()
            })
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
