import { bestEffort } from "@obsidion/core/errors"
import { DEFAULT_CONTRACTS, getHardcodedArtifact } from "@obsidion/sdk"
import { warmSyncBackend } from "./platform/barretenberg"
import { ACTIVE_TAB_LOCK } from "./platform/storage/activeTabLifecycle"
import type { FreshOrigin } from "./platform/storage/freshOrigin"
import { isPayPath } from "./app/pxeBoot"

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

export async function warmBoot(pathname: string, origin: FreshOrigin): Promise<void> {
  void origin.check()
  if (isPayPath(pathname)) return
  if (await walletRunsElsewhere()) return
  const barretenberg = warmSyncBackend()
  if (pathname === "/link" || pathname === "/p") {
    void bestEffort(
      "unknown",
      barretenberg.then(() => getHardcodedArtifact(DEFAULT_CONTRACTS.paylinkDirect)),
    )
  }
}
