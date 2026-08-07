/**
 * The pending-registration badge state for the tag surfaces (home top bar, profile). Follows the
 * store's list changes plus a slow interval — escalation is time-based, so a stuck record must
 * eventually re-project without a store write.
 */

import { useEffect, useState } from "react"
import {
  PendingRegistrationStore,
  registrationUiState,
  type PendingRegistrationRecord,
  type RegistrationUiState,
} from "@obsidion/front-core"

const ESCALATION_RECHECK_MS = 60_000

export interface RegistrationSnapshot {
  state: RegistrationUiState
  record: PendingRegistrationRecord | null
}

/** The record the badges act on: the open one, else the latest unacknowledged failure. */
function badgeRecord(store: PendingRegistrationStore): PendingRegistrationRecord | null {
  return store.current() ?? store.latestFailed()
}

export function useRegistrationState(): RegistrationSnapshot {
  const [snapshot, setSnapshot] = useState<RegistrationSnapshot>({ state: "none", record: null })

  useEffect(() => {
    let store: PendingRegistrationStore
    try {
      store = PendingRegistrationStore.get()
    } catch {
      // Store not registered yet (boot ordering) — stays "none" until a re-mount.
      return
    }
    const recompute = () => {
      const record = badgeRecord(store)
      setSnapshot({ state: registrationUiState(record), record })
    }
    recompute()
    const unsubscribe = store.onListChanged(recompute)
    const timer = setInterval(recompute, ESCALATION_RECHECK_MS)
    return () => {
      unsubscribe()
      clearInterval(timer)
    }
  }, [])

  return snapshot
}
