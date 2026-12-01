import type { Leaving, Store, Task, WalletPlatform } from "@obsidion/front-core/headless"
import { signOut, type SignOutPage } from "./signOut"

/** What a logout reads of the front beside its sign-out: its session holder and its report. */
type LogoutPlatform = Pick<WalletPlatform, "session" | "errors">

/**
 * The page a logout leaves: its exit state and the task that ends it, and the tab's signup and
 * past-user check it forgets.
 */
type LeavingPage = {
  leaving: Store<Leaving>
  tasks: { leave: Task }
  wake(task: Task): Promise<void>
  signup: { clear(): void }
  pastUser: { setVerified(verified: undefined): void }
  platform: LogoutPlatform
}

/**
 * Local sign-out. The passkey and the on-chain claim survive, so /enter brings the account back.
 * A full reload, not a route change: the front-core store singletons cache the signed-out
 * account's state and would leak it into the next account on this browser. A failed removal is
 * reported and the page stays. Once the removal commits, the page's `leave` task stops the PXE and
 * reloads, retrying a failed shutdown before it reports one.
 */
export async function logout(page: SignOutPage & LeavingPage): Promise<void> {
  const { platform } = page
  // No route may react to the cleared identity before the reload.
  page.leaving.set("leaving")
  try {
    await signOut(page)
  } catch (e) {
    page.leaving.set("no")
    platform.errors.logoutFailed(e)
    return
  }
  page.signup.clear()
  page.pastUser.setVerified(undefined)
  // Before the PXE stops: a task that ran against a stopped PXE would fail and save a backoff.
  platform.session.stopSession()
  page.leaving.set("stopping")
  await page.wake(page.tasks.leave)
}
