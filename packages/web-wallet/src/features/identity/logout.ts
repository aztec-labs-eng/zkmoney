import { showReportableError } from "../../errors/errorModal"
import { campaignSignedOutUrl } from "./campaignReturn"
import { signOut } from "./signOut"

/**
 * Local sign-out. The passkey and the on-chain claim survive, so /enter brings the account back.
 * A full reload, not a route change: the front-core store singletons cache the signed-out
 * account's state and would leak it into the next account on this browser. A store that refuses
 * the removal is reported and nothing reloads: a reload would reopen from whatever it kept.
 *
 * It lands on the campaign signed out of the campaign too, which is where signing up and signing
 * back in both start. A build with no campaign (a local pair, a self-hosted wallet, the e2e) keeps
 * the wallet's own route.
 */
export async function logout(): Promise<void> {
  try {
    await signOut()
  } catch (e) {
    showReportableError(e, "identity:logout", { message: "Couldn't sign out. Try again." })
    return
  }
  location.assign(campaignSignedOutUrl() || "/claim")
}
