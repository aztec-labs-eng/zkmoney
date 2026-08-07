/**
 * The pending-registration badge state for the tag surfaces (home top bar, profile). Follows the
 * store's list changes plus a slow interval — escalation is time-based, so a stuck record must
 * eventually re-project without a store write.
 */

import { useEffect, useState } from "react"
import {
  registrationUiState,
  type PendingRegistrationStore,
  type PendingRegistrationRecord,
  type RegistrationUiState,
} from "@obsidion/front-core"

import { pendingRegistrationStore } from "../onboarding/pendingRegistrationStore"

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
    const store = pendingRegistrationStore()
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
