import { showReportableError } from "../../errors/errorModal"
import { signOut } from "./signOut"

/**
 * Local sign-out. The passkey and the on-chain claim survive, so /enter brings the account back.
 * A full reload, not a route change: the front-core store singletons cache the signed-out
 * account's state and would leak it into the next account on this browser. A store that refuses
 * the removal is reported and nothing reloads: a reload would reopen from whatever it kept.
 */
export async function logout(): Promise<void> {
  try {
    await signOut()
  } catch (e) {
    showReportableError(e, "identity:logout", { message: "Couldn't sign out. Try again." })
    return
  }
  location.assign("/claim")
}
