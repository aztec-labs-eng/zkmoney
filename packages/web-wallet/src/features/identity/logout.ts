import { stopSession, type Leaving } from "../../session/session"
import type { Pace } from "@obsidion/core/cadence"
import type { Service, Store } from "@obsidion/front-core"
import type { ObsidionWallet } from "@obsidion/sdk"
import { leavePage } from "../../platform/storage/walletStorage"
import { showReportableError } from "../../errors/errorModal"
import { signOut, type SignOutPage } from "./signOut"

const FAILED = "Couldn't sign out. Try again."
/** The waits before a failed shutdown's next tries; past them it is reported. */
const RETRY_MS = [500, 2_000]

type LeavingPage = {
  leaving: Store<Leaving>
  pace: Pick<Pace, "wait">
  signup: { clear(): void }
  pastUser: { setVerified(verified: undefined): void }
}

/** Stops the page's PXE, if it booted. */
export async function stopPageWallet({ wallet }: { wallet: Service<ObsidionWallet> }) {
  if (wallet.get().status === "ready") await (await wallet.ready()).pxe.stop()
}

/**
 * Local sign-out. The passkey and the on-chain claim survive, so /enter brings the account back.
 * A full reload, not a route change: the front-core store singletons cache the signed-out
 * account's state and would leak it into the next account on this browser. The PXE must release
 * its OPFS handles before that reload or the next document can race them while opening its store.
 * A failed removal is reported and the page stays. Once the removal commits, the page shows no
 * route until it reloads, so a shutdown that keeps failing is reported with a retry.
 */
export async function logout(
  page: SignOutPage & LeavingPage,
  stopPxe: () => Promise<void>,
): Promise<void> {
  // No route may react to the cleared identity before the reload.
  page.leaving.set("leaving")
  try {
    await signOut(page)
  } catch (e) {
    page.leaving.set("no")
    showReportableError(e, "identity:logout", { message: FAILED })
    return
  }
  page.signup.clear()
  page.pastUser.setVerified(undefined)
  // Before the PXE stops: a task that ran against a stopped PXE would fail and save a backoff.
  stopSession()
  await leave(page, stopPxe)
}

async function leave(page: LeavingPage, stopPxe: () => Promise<void>): Promise<void> {
  page.leaving.set("leaving")
  for (let failures = 0; ; failures++) {
    try {
      await stopPxe()
      break
    } catch (e) {
      const wait = RETRY_MS[failures]
      if (wait === undefined) {
        page.leaving.set("stuck")
        showReportableError(e, "identity:logout", {
          message: FAILED,
          retry: { label: "Try again", run: () => void leave(page, stopPxe) },
        })
        return
      }
      await page.pace.wait(wait)
    }
  }
  await leavePage("/claim")
}
