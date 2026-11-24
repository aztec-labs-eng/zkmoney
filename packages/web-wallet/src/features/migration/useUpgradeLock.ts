import { useSyncExternalStore } from "react"
import { isDemoMode } from "../../dev/demoFlag"
import { useSession } from "@obsidion/front-core/react"
import {
  upgradeLockNow,
  upgradeLockReads,
  type CheckedLock,
} from "@obsidion/wallet-features/flows/migration/upgradeLock"

/** The account's upgrade lock, re-read whenever it may change. The demo is never locked. */
export function useUpgradeLock(account: string | undefined): CheckedLock {
  const [changes, checked] = upgradeLockReads
  useSyncExternalStore(changes.subscribe, changes.get)
  useSyncExternalStore(checked.subscribe, checked.get)
  return upgradeLockNow(useSession().page, isDemoMode() ? undefined : account)
}
