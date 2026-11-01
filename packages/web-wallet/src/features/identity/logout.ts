import { stopSession } from "../../session/session"
import type { Store } from "@obsidion/front-core"
import { leavePage } from "../../platform/storage/walletStorage"
import { showReportableError } from "../../errors/errorModal"
import { signOut, type SignOutPage } from "./signOut"

/**
 * Local sign-out. The passkey and the on-chain claim survive, so /enter brings the account back.
 * A full reload, not a route change: the front-core store singletons cache the signed-out
 * account's state and would leak it into the next account on this browser. The PXE must release
 * its OPFS handles before that reload or the next document can race them while opening its store.
 * A failed removal or shutdown is reported and nothing reloads.
 */
export async function logout(
  page: SignOutPage & { leaving: Store<boolean> },
  stopPxe: () => Promise<void>,
): Promise<void> {
  // The cleared identity must not route this page to /claim before the reload does.
  page.leaving.set(true)
  try {
    await signOut(page)
    await stopPxe()
  } catch (e) {
    page.leaving.set(false)
    showReportableError(e, "identity:logout", { message: "Couldn't sign out. Try again." })
    return
  }
  stopSession()
  await leavePage("/claim")
}
