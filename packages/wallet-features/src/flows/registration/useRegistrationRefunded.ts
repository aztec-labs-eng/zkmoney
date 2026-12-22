import type {
  PendingRegistrationRecord,
  RegistrationRecovery,
  Session,
} from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"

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
