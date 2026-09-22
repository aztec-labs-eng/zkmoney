import { useCallback, useEffect, useRef, useState, type ReactNode } from "react"
import { BootSplash } from "./components/BootSplash"
import { GlassPill, GradientButton } from "./components/Chrome"
import { Modal } from "./components/Modal"
import { openWalletEnter } from "./registration/handoff"
import { arrivedSignedOut, completeSignOut, stripSignedOutParam } from "./signedOut"
import {
  completeWalletSignIn,
  readWalletSignIn,
  type WalletSignInOutcome,
  type WalletSignInProof,
} from "./walletSignIn"

/** What the wallet sent this page load to do to the campaign session, if anything. */
export type WalletArrival = { kind: "signed-out" } | { kind: "sign-in"; proof: WalletSignInProof }

export function readWalletArrival(location: Location = window.location): WalletArrival | null {
  const proof = readWalletSignIn(location.hash)
  if (proof) return { kind: "sign-in", proof }
  if (arrivedSignedOut(location.search)) return { kind: "signed-out" }
  return null
}

type Phase =
  /** The URL asks, but the wallet did not send this navigation: only the user can say. */
  | { id: "confirm" }
  | { id: "pending" }
  | { id: "failed"; outcome: Exclude<WalletSignInOutcome, "done"> }
  | { id: "done" }

/**
 * The gate the shell mounts behind when the wallet sent someone here. The session it asks this
 * page to end, or to open, is settled before the shell reads the joined flag, so a screen of the
 * user on their way out never flashes, and one of a user arriving never paints early. What shows
 * meanwhile names nobody. A request that fails, or answers nothing in time, holds the shell and
 * offers the retry; the URL's ask is acted on unasked only when the wallet sent the navigation.
 */
export function WalletArrival({
  arrival,
  fromWallet,
  children,
}: {
  arrival: WalletArrival | null
  fromWallet: boolean
  children: ReactNode
}) {
  const [phase, setPhase] = useState<Phase>(() =>
    arrival === null ? { id: "done" } : fromWallet ? { id: "pending" } : { id: "confirm" },
  )
  const running = useRef(false)

  const run = useCallback(async () => {
    if (!arrival || running.current) return
    running.current = true
    setPhase({ id: "pending" })
    const outcome =
      arrival.kind === "signed-out"
        ? await completeSignOut()
        : await completeWalletSignIn(arrival.proof)
    running.current = false
    if (outcome !== "done") {
      setPhase({ id: "failed", outcome })
      return
    }
    // Only now: until a sign-out lands, a reload asks for it again rather than landing as a visit
    // whose session may still stand.
    stripSignedOutParam()
    setPhase({ id: "done" })
  }, [arrival])

  useEffect(() => {
    if (arrival && fromWallet) void run()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- decided once, at mount
  }, [])

  /** Leaves the session as it is: the URL's ask is dropped and the page is an ordinary visit. */
  const decline = () => {
    stripSignedOutParam()
    setPhase({ id: "done" })
  }

  if (phase.id === "done") return children
  if (!arrival || phase.id === "pending") return <BootSplash />

  const signingOut = arrival.kind === "signed-out"
  let title: string
  let text: string
  let primary: { label: string; onClick: () => void }
  let secondary: { label: string; onClick: () => void } | undefined
  if (phase.id === "confirm") {
    title = signingOut ? "Sign out of the waitlist?" : "Sign in to the waitlist?"
    text = signingOut
      ? "This link asks to end your waitlist session on this device."
      : "This link signs you in to the waitlist on this device."
    primary = { label: signingOut ? "Sign out" : "Sign in", onClick: () => void run() }
    secondary = { label: "Not now", onClick: decline }
  } else if (signingOut) {
    title = "Couldn't sign you out"
    text = "Your waitlist session is still open on this device. Try again."
    primary = { label: "Try again", onClick: () => void run() }
  } else if (phase.outcome === "expired") {
    title = "This sign-in link has expired"
    text = "Sign in again from the wallet."
    primary = { label: "Sign in", onClick: openWalletEnter }
    secondary = { label: "Not now", onClick: decline }
  } else {
    title = "Couldn't sign you in"
    text = "Try again."
    primary = { label: "Try again", onClick: () => void run() }
    secondary = { label: "Not now", onClick: decline }
  }
  return (
    <>
      <BootSplash />
      <Modal className="lcw-sheet--result">
        <div className="lcw-result" data-testid="wallet-arrival" data-phase={phase.id}>
          <h2>{title}</h2>
          <p>{text}</p>
          <GradientButton onClick={primary.onClick}>{primary.label}</GradientButton>
          {secondary && <GlassPill onClick={secondary.onClick}>{secondary.label}</GlassPill>}
        </div>
      </Modal>
    </>
  )
}
