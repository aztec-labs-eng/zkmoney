import { useEffect, useRef, useState } from "react"
import { isPasskeyPolicyError } from "@obsidion/passkey-web"
import { GlassPill, GradientButton } from "../components/Chrome"
import { Modal, Spinner } from "../components/Modal"
import { PasskeyRefusal, type RefusalState } from "../components/PasskeyRefusal"
import { ReportErrorLink } from "../components/ReportError"
import { fetchSessionUser } from "../auth"
import { selectCampaignIdentity, signInCurrentIdentity } from "../registration/campaignAccount"
import { useApp } from "../state/app"

type Step =
  | { id: "busy"; label: string }
  | { id: "refused"; reason: RefusalState }
  | { id: "error"; message?: string; cause?: unknown }

/**
 * Passkey sign-in for a returning user (the landing page's Sign in entries): assert an existing
 * passkey, sign its identity into the session, and land on the joined screens. The assertion runs
 * straight from the opening click and names no route: the browser's own chooser lists every
 * passkey it can reach, this computer's copy through a password manager's extension among them.
 * Every policy refusal is shown in the campaign's words.
 */
export function SignInFlow({ onClose }: { onClose: () => void }) {
  const { join } = useApp()
  const [step, setStep] = useState<Step>({ id: "busy", label: "Signing in with your passkey…" })

  /** What "Try again" re-runs, set by whichever stage failed. */
  const resume = useRef<() => void>(() => {})

  const run = async () => {
    setStep({ id: "busy", label: "Signing in with your passkey…" })
    try {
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

  // Starts on mount, once: the opening click is the user activation the ceremony rides on.
  const started = useRef(false)
  useEffect(() => {
    if (started.current) return
    started.current = true
    void run()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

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
    <Modal>
      <div className="lcw-signing">
        <Spinner />
        <p>{step.label}</p>
      </div>
    </Modal>
  )
}
