import type { Service, Store } from "@obsidion/front-core/headless"
import { signOut, type SignOutDeps, type SignOutPage } from "./signOut"

/** What a logout runs of the front beside its sign-out: its session holder, its exit and its report. */
export interface LogoutDeps extends SignOutDeps {
  /** Stops the open session's tasks. */
  stopSession(): void
  /** Leaves for sign-in with a full reload. */
  leavePage(): Promise<void>
  /** Reports a logout that failed; `retry` runs the failed step again. */
  logoutFailed(error: unknown, retry?: () => void): void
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
 * A failed removal is reported and the page stays. Once the removal commits, the page holds until
 * it reloads, so a failed shutdown is reported with a retry.
 */
export async function logout(
  page: SignOutPage & { leaving: Store<boolean>; identityDeps: LogoutDeps },
  stopPxe: () => Promise<void>,
): Promise<void> {
  const deps = page.identityDeps
  // The cleared identity must not route this page to /claim before the reload does.
  page.leaving.set(true)
  try {
    await signOut(page)
  } catch (e) {
    page.leaving.set(false)
    deps.logoutFailed(e)
    return
  }
  // Before the PXE stops: a task that ran against a stopped PXE would fail and save a backoff.
  deps.stopSession()
  await leave(deps, stopPxe)
}

async function leave(deps: LogoutDeps, stopPxe: () => Promise<void>): Promise<void> {
  try {
    await stopPxe()
  } catch (e) {
    deps.logoutFailed(e, () => void leave(deps, stopPxe))
    return
  }
  await deps.leavePage()
}
