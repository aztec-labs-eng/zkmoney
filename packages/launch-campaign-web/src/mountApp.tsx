import type { ReactNode } from "react"
import type { Root } from "react-dom/client"
import { Backdrop } from "./components/Chrome"
import { Spinner } from "./components/Modal"
import { arrivedSignedOut, completeSignOut } from "./signedOut"

/** What a wallet sign-out shows while the campaign session ends: nothing user-bearing. */
function SigningOut() {
  return (
    <div className="lcw-screen">
      <Backdrop dim />
      <div className="lcw-signing-in" role="status" data-testid="signing-out">
        <Spinner size={40} />
        <p>Signing you out&hellip;</p>
      </div>
    </div>
  )
}

/**
 * Mounts `app`. A sign-out the wallet handed back clears this page's state before anything paints,
 * shows its progress while the server ends the session, and mounts `app` once the server answered
 * or the deadline passed: the shell reads the joined flag as it mounts, and a user-bearing screen
 * must never flash for someone on their way out.
 */
export async function mountApp(
  root: Pick<Root, "render">,
  app: ReactNode,
  timeoutMs?: number,
): Promise<void> {
  if (arrivedSignedOut()) {
    const ended = completeSignOut(timeoutMs)
    root.render(<SigningOut />)
    await ended
  }
  root.render(app)
}
