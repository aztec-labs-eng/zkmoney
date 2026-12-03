import { bestEffort } from "@obsidion/core/errors"
import { DEFAULT_CONTRACTS, getHardcodedArtifact } from "@obsidion/sdk"
import { warmSyncBackend } from "./platform/barretenberg"
import { ACTIVE_TAB_LOCK } from "./platform/storage/activeTabLifecycle"
import type { FreshOrigin } from "./platform/storage/freshOrigin"
import { isPayPath } from "./app/pxeBoot"

/** Another tab runs the wallet, so this one boots no PXE unless the visitor takes it over. */
async function walletRunsElsewhere(): Promise<boolean> {
  const held = await bestEffort(
    "boot.locksUnread",
    (async () => {
      const locks = (navigator as Navigator & { locks?: LockManager }).locks
      return ((await locks?.query()) ?? {}).held ?? []
    })(),
  )
  return (held ?? []).some((lock) => lock.name === ACTIVE_TAB_LOCK)
}

/** Starts what the boot waits on, as soon as the wallet chunk runs. */
export async function warmBoot(pathname: string, origin: FreshOrigin): Promise<void> {
  // Before this page creates a wallet database of its own.
  void origin.check()
  // A pay page's PXE waits for a screen to need it.
  if (isPayPath(pathname)) return
  if (await walletRunsElsewhere()) return
  // The PXE's largest download.
  const barretenberg = warmSyncBackend()
  // A payment link's first read loads its escrow's artifact: fetched once that download is in.
  if (pathname === "/link" || pathname === "/p") {
    void bestEffort(
      "unknown",
      barretenberg.then(() => getHardcodedArtifact(DEFAULT_CONTRACTS.paylinkDirect)),
    )
  }
}
