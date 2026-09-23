import { useEffect, useState } from "react"
import { Backdrop, GlassPill, GradientButton, LandingHeader } from "../components/Chrome"
import { Modal, Spinner } from "../components/Modal"
import { completeSignOut, stripSignedOutMarker } from "../signedOut"

/**
 * The page a wallet sign-out lands on, held in front of the shell until the campaign session is
 * ended too. Nothing user-bearing paints meanwhile; a sign-out the server did not confirm holds a
 * retry rather than letting the shell restore what it failed to end.
 */
export function SigningOutGate({ onDone, timeoutMs }: { onDone: () => void; timeoutMs?: number }) {
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    setFailed(false)
    void completeSignOut({ timeoutMs, signal: controller.signal }).then((outcome) => {
      if (controller.signal.aborted) return
      if (outcome === "done") onDone()
      else setFailed(true)
    })
    return () => controller.abort()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- each attempt runs once
  }, [attempt])

  return (
    <div className="lcw-screen lcw-landing">
      <Backdrop />
      <LandingHeader />
      {failed ? (
        <Modal className="lcw-sheet--result">
          <div className="lcw-result" data-testid="sign-out-failed">
            <h2>Couldn't sign you out</h2>
            <p>
              The wallet is signed out, but the waitlist didn't confirm. Try again to end that
              session too.
            </p>
            <GradientButton onClick={() => setAttempt((n) => n + 1)}>Try again</GradientButton>
            <GlassPill
              onClick={() => {
                stripSignedOutMarker()
                onDone()
              }}
            >
              Continue anyway
            </GlassPill>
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
