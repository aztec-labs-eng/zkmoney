/** The view's refund read; the session's recovery is wallet-features'. */
import type { PendingRegistrationRecord } from "@obsidion/front-core"
import { useSession, useStore } from "@obsidion/front-core/react"

/** Whether the record's refund settled; the `registrationRefunds` task reconciles it. */
export function useRegistrationRefunded(record: PendingRegistrationRecord | null): boolean {
  const { sipaDeposits, registrations, registrationRecovery: recovery } = useSession()
  useStore(sipaDeposits.view)
  useStore(registrations.view)
  return record !== null && recovery.refunded(record)
}
