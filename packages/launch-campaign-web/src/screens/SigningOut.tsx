import { useEffect, useState } from "react"
import { Backdrop, GlassPill, GradientButton, LandingHeader } from "../components/Chrome"
import { Modal, Spinner } from "../components/Modal"
import { hasCurrentCampaignSession } from "../registration/campaignSession"
import { completeSignOut, stripSignedOutMarker } from "../signedOut"

type Phase = "confirm" | "pending" | "failed" | "nothing"

/**
 * The page a wallet sign-out lands on, held in front of the shell until the campaign session is
 * ended too. The marker on the URL is public, so the session this browser holds is ended only on
 * the user's own confirmation here; declining keeps it. Nothing user-bearing paints meanwhile, and
 * a sign-out the server did not confirm holds a retry rather than letting the shell restore what it
 * failed to end. A browser holding no campaign session has nothing to end and goes straight on.
 */
export function SigningOutGate({ onDone, timeoutMs }: { onDone: () => void; timeoutMs?: number }) {
  const [phase, setPhase] = useState<Phase>(() =>
    hasCurrentCampaignSession() ? "confirm" : "nothing",
  )

  const leave = () => {
    stripSignedOutMarker()
    onDone()
  }

  useEffect(() => {
    if (phase === "nothing") leave()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- decided once, on mount
  }, [])

  useEffect(() => {
    if (phase !== "pending") return
    const controller = new AbortController()
    void completeSignOut({ timeoutMs, signal: controller.signal }).then((outcome) => {
      if (controller.signal.aborted) return
      if (outcome === "done") onDone()
      else setPhase("failed")
    })
    return () => controller.abort()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- each attempt runs once
  }, [phase])

  return (
    <div className="lcw-screen lcw-landing">
      <Backdrop />
      <LandingHeader />
      {phase === "confirm" ? (
        <Modal className="lcw-sheet--result">
          <div className="lcw-result" data-testid="sign-out-confirm">
            <h2>Sign out of the waitlist?</h2>
            <p>
              You're signed out of the wallet. Sign out of your zk.money waitlist account on this
              browser too?
            </p>
            <GradientButton onClick={() => setPhase("pending")}>Sign out</GradientButton>
            <GlassPill onClick={leave}>Stay signed in</GlassPill>
          </div>
        </Modal>
      ) : phase === "failed" ? (
        <Modal className="lcw-sheet--result">
          <div className="lcw-result" data-testid="sign-out-failed">
            <h2>Couldn't sign you out</h2>
            <p>
              The wallet is signed out, but the waitlist didn't confirm. Try again to end that
              session too.
            </p>
            <GradientButton onClick={() => setPhase("pending")}>Try again</GradientButton>
            <GlassPill onClick={leave}>Continue anyway</GlassPill>
          </div>
        </Modal>
      ) : (
        <div className="lcw-signing-in" data-testid="signing-out">
          <Spinner size={40} />
          <p>Signing you out&hellip;</p>
        </div>
      )}
    </div>
  )
}
