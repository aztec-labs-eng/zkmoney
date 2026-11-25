import { useSyncExternalStore } from "react"
import {
  upgradeLockNow,
  upgradeLockReads,
  type CheckedLock,
  type UpgradeLockPage,
} from "./upgradeLock"

/** The account's upgrade lock, re-read whenever it may change. The demo is never locked. */
export function useUpgradeLock(
  session: { page: UpgradeLockPage },
  account: string | undefined,
  demo: boolean,
): CheckedLock {
  const [changes, checked] = upgradeLockReads
  useSyncExternalStore(changes.subscribe, changes.get)
  useSyncExternalStore(checked.subscribe, checked.get)
  return upgradeLockNow(session.page, demo ? undefined : account)
}
