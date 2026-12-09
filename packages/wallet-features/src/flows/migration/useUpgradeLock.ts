import { useSyncExternalStore } from "react"
import {
  upgradeLockNow,
  upgradeLockReads,
  type CheckedLock,
  type UpgradeLockSession,
} from "./upgradeLock"

/** The account's upgrade lock, re-read whenever it may change. The demo is never locked. */
export function useUpgradeLock(
  session: UpgradeLockSession,
  account: string | undefined,
  demo: boolean,
): CheckedLock {
  const [changes, checked] = upgradeLockReads
  const marks = session.rotationMarks.view
  useSyncExternalStore(changes.subscribe, changes.get)
  useSyncExternalStore(checked.subscribe, checked.get)
  useSyncExternalStore(marks.subscribe, marks.get)
  return upgradeLockNow(session, demo ? undefined : account)
}
