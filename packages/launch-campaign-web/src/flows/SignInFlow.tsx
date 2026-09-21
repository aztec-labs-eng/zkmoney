import { useEffect, useRef, useState } from "react"
import {
  type PhoneReach,
  PhoneUnreachableError,
  currentDevicePosture,
  currentPhoneReach,
  isPasskeyPolicyError,
  mayStartLaptopCeremony,
} from "@obsidion/passkey-web"
import { GlassPill, GradientButton } from "../components/Chrome"
import { Modal, Spinner } from "../components/Modal"
import { PasskeyRefusal, type RefusalState } from "../components/PasskeyRefusal"
import { PhoneSteps } from "../components/PhoneSteps"
import { ReportErrorLink } from "../components/ReportError"
import { fetchSessionUser } from "../auth"
import { selectCampaignIdentity, signInCurrentIdentity } from "../registration/campaignAccount"
import { useApp } from "../state/app"

type Step =
  | { id: "busy"; label: string; cancellable?: boolean }
  | { id: "phoneSteps"; reach: PhoneReach }
  | { id: "refused"; reason: RefusalState }
  | { id: "error"; message?: string; cause?: unknown }

/**
 * Passkey sign-in for a returning user (the landing page's Sign in entries): assert an existing
 * passkey, sign its identity into the session, and land on the joined screens. Same passkey rules
 * as Register — a laptop is walked through the phone steps first, and every policy refusal is
 * shown in the campaign's words.
 */
export function SignInFlow({ onClose }: { onClose: () => void }) {
  const { join } = useApp()
  const [step, setStep] = useState<Step>({ id: "busy", label: "Signing in with your passkey…" })

  /** Bumped to drop a probe whose result arrives after a cancel. */
  const probeToken = useRef(0)
  const mounted = useRef(true)
  /** What "Try again" re-runs, set by whichever stage failed. */
  const resume = useRef<() => void>(() => {})
  useEffect(() => {
    mounted.current = true
    return () => void (mounted.current = false)
  }, [])

  const run = async () => {
    setStep({ id: "busy", label: "Signing in with your passkey…" })
    try {
      // An assertion cannot be steered to a route, so no laptop hints ride along.
      await selectCampaignIdentity("passkey", "")
    } catch (err) {
      // A dismissed sheet surfaces as NotAllowedError: close quietly.
      if ((err as { name?: string } | null)?.name === "NotAllowedError") return onClose()
      resume.current = () => void run()
      if (isPasskeyPolicyError(err)) {
        setStep({ id: "refused", reason: { name: err.name, message: err.message } })
        return
      }
      setStep({ id: "error", message: err instanceof Error ? err.message : undefined, cause: err })
      return
    }
    setStep({ id: "busy", label: "Signing you in…" })
    try {
      await signInCurrentIdentity()
      const user = await fetchSessionUser()
      if (!user)
        throw new Error("This account has no tag yet. Choose your tag to finish signing up.")
      join(user)
    } catch (err) {
      resume.current = () => void run()
      setStep({ id: "error", message: err instanceof Error ? err.message : undefined, cause: err })
    }
  }

  const begin = async () => {
    if (currentDevicePosture() !== "laptop") {
      await run()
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
      resume.current = () => void begin()
      setStep({ id: "refused", reason: { name: err.name, message: err.message } })
      return
    }
    setStep({ id: "phoneSteps", reach })
  }

  // Starts on mount, once: the opening click is the user activation the ceremony rides on.
  const started = useRef(false)
  useEffect(() => {
    if (started.current) return
    started.current = true
    void begin()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const cancelProbe = () => {
    probeToken.current++
    onClose()
  }

  if (step.id === "phoneSteps") {
    return (
      <Modal onClose={onClose}>
        <div className="lcw-sheet-form">
          <PhoneSteps onContinue={() => void run()} onCancel={onClose} reach={step.reach} />
        </div>
      </Modal>
    )
  }

  if (step.id === "refused") {
    return (
      <Modal className="lcw-sheet--result" onClose={onClose}>
        <PasskeyRefusal error={step.reason} onRetry={() => resume.current()} onBack={onClose} />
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
          <p>{step.message ?? "Couldn't sign you in. Try again."}</p>
          <GradientButton onClick={() => resume.current()}>Try again</GradientButton>
          <GlassPill onClick={onClose}>Back</GlassPill>
          <ReportErrorLink
            context="campaign:reserve"
            title="Sign in failed"
            error={step.cause ?? step.message ?? "sign in failed"}
          />
        </div>
      </Modal>
    )
  }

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
