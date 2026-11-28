import type { Leaving, Service, Store, WalletPlatform } from "@obsidion/front-core/headless"
import { signOut, type SignOutPage } from "./signOut"

/** What a logout reads of the front beside its sign-out: its session holder, its exit and its report. */
type LogoutPlatform = Pick<WalletPlatform, "session" | "navigation" | "errors">

/** The page a logout leaves: its exit state, and the tab's signup and past-user check it forgets. */
type LeavingPage = {
  leaving: Store<Leaving>
  signup: { clear(): void }
  pastUser: { setVerified(verified: undefined): void }
  platform: LogoutPlatform
}

/** Stops the page's PXE, if it booted. */
export async function stopPageWallet({
  wallet,
}: {
  wallet: Service<{ pxe: { stop(): Promise<void> } }>
}) {
  if (wallet.get().status === "ready") await (await wallet.ready()).pxe.stop()
}

/**
 * Local sign-out. The passkey and the on-chain claim survive, so /enter brings the account back.
 * A full reload, not a route change: the front-core store singletons cache the signed-out
 * account's state and would leak it into the next account on this browser. The PXE must release
 * its OPFS handles before that reload or the next document can race them while opening its store.
 * A failed removal is reported and the page stays. Once the removal commits, the page shows no
 * route until it reloads, so a failed shutdown is reported with a retry.
 */
export async function logout(
  page: SignOutPage & LeavingPage,
  stopPxe: () => Promise<void>,
): Promise<void> {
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
  await leave(page, stopPxe)
}

async function leave(page: LeavingPage, stopPxe: () => Promise<void>): Promise<void> {
  page.leaving.set("leaving")
  try {
    await stopPxe()
  } catch (e) {
    // A shutdown that fails is reported with a retry: the page shows no route until it reloads.
    page.leaving.set("stuck")
    page.platform.errors.logoutFailed(e, () => void leave(page, stopPxe))
    return
  }
  await page.platform.navigation.leavePage()
}
