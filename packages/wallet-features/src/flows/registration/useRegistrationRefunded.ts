/** The view's refund read; the session's recovery is wallet-features'. */
import type {
  PendingRegistrationRecord,
  RegistrationRecovery,
  Session,
} from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"

/** Whether the record's refund settled; the `registrationRefunds` task reconciles it. */
export function useRegistrationRefunded(
  {
    sipaDeposits,
    registrations,
    registrationRecovery: recovery,
  }: Pick<Session, "sipaDeposits" | "registrations"> & {
    registrationRecovery: RegistrationRecovery
  },
  record: PendingRegistrationRecord | null,
): boolean {
  useStore(sipaDeposits.view)
  useStore(registrations.view)
  return record !== null && recovery.refunded(record)
}
