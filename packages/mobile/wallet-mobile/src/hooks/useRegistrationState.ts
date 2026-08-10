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
function badgeRecord(
  store: PendingRegistrationStore,
  l2Address?: string,
): PendingRegistrationRecord | null {
  return store.current(l2Address) ?? store.latestFailed(l2Address)
}

/**
 * `activeL2Address` scopes the badge to the active wallet — a registration another wallet on this
 * device left in flight must not pin this one's status. Unscoped while the account is still
 * loading.
 */
export function useRegistrationState(activeL2Address?: string): RegistrationSnapshot {
  const [snapshot, setSnapshot] = useState<RegistrationSnapshot>({ state: "none", record: null })

  useEffect(() => {
    const store = pendingRegistrationStore()
    const recompute = () => {
      const record = badgeRecord(store, activeL2Address)
      setSnapshot({ state: registrationUiState(record), record })
    }
    recompute()
    const unsubscribe = store.onListChanged(recompute)
    const timer = setInterval(recompute, ESCALATION_RECHECK_MS)
    return () => {
      unsubscribe()
      clearInterval(timer)
    }
  }, [activeL2Address])

  return snapshot
}
