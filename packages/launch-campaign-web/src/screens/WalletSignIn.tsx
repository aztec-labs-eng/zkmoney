import { useEffect, useState } from "react"
import { GlassPill, GradientButton } from "../components/Chrome"
import { Modal } from "../components/Modal"
import { setJoined } from "../mocks"
import { openWalletEnter } from "../registration/handoff"
import {
  completeWalletSignIn,
  type WalletSessionProof,
  type WalletSignInOutcome,
} from "../registration/walletSignIn"
import { SigningIn } from "./Landing"

/**
 * The page a wallet sign-in returns to, held in front of the shell until the proof it carried has
 * opened the campaign session. The shell then mounts as a joined user; any other answer names its
 * way on, and the landing page is always one tap away.
 */
export function WalletSignInGate({
  proof,
  onDone,
  timeoutMs,
}: {
  proof: WalletSessionProof
  onDone: () => void
  timeoutMs?: number
}) {
  const [outcome, setOutcome] = useState<WalletSignInOutcome | "pending">("pending")
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let cancelled = false
    setOutcome("pending")
    void completeWalletSignIn(proof, { timeoutMs }).then((answer) => {
      if (cancelled) return
      if (answer === "signed-in") {
        setJoined(true)
        onDone()
      } else setOutcome(answer)
    })
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- each attempt runs once
  }, [attempt])

  if (outcome === "pending") return <SigningIn />

  const copy =
    outcome === "unknown-account"
      ? {
          title: "No tag reserved yet",
          body: "This passkey hasn't reserved a tag on zk.money. Choose your tag to sign up.",
          primary: { label: "Choose your tag", run: onDone },
        }
      : outcome === "failed"
      ? {
          title: "Couldn't sign you in",
          body: "The waitlist didn't answer. Check your connection and try again.",
          primary: { label: "Try again", run: () => setAttempt((n) => n + 1) },
        }
      : {
          title: "Sign in again",
          body: "This sign-in has expired or was already used. Sign in with your passkey again.",
          primary: { label: "Sign in", run: openWalletEnter },
        }

  return (
    <SigningIn>
      <Modal className="lcw-sheet--result">
        <div className="lcw-result" data-testid={`wallet-signin-${outcome}`}>
          <h2>{copy.title}</h2>
          <p>{copy.body}</p>
          <GradientButton onClick={copy.primary.run}>{copy.primary.label}</GradientButton>
          {outcome !== "unknown-account" && <GlassPill onClick={onDone}>Not now</GlassPill>}
        </div>
      </Modal>
    </SigningIn>
  )
}
