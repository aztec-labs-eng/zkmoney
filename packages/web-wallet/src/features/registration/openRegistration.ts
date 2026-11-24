/** Where the open registration stands, kept current over the session the view runs in. */
import type { PendingRegistrationRecord, RegistrationStage } from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import {
  nameClaimPending,
  openRegistration,
  registrationDepositOwed,
  registrationTagChangeable,
  registrationTagConfirmed,
  type OpenRegistration,
  type OpenRegistrationReads,
} from "@obsidion/wallet-features/engine/registration/openRegistration"
import { readRegistrationStage } from "@obsidion/wallet-features/engine/registration/registrationStage"
import { useSession } from "../../session/session"

/** Re-renders on every store a stage reads, over the session the view runs in, and returns it. */
function useStageReads(): OpenRegistrationReads {
  const session = useSession()
  useStore(session.registrations.view)
  useStore(session.sipaDeposits.view)
  useStore(session.withdrawals.list)
  useStore(session.identity)
  return session
}

/** `registrationDepositOwed`, kept current. */
export function useRegistrationDepositOwed(): boolean {
  return registrationDepositOwed(useStageReads())
}

/** `nameClaimPending`, kept current. */
export function useNameClaimPending(): boolean {
  return nameClaimPending(useStageReads())
}

/** `readRegistrationStage` for one record, kept current. Null without a record. */
export function useRegistrationStage(
  record: PendingRegistrationRecord,
): RegistrationStage | undefined
export function useRegistrationStage(
  record: PendingRegistrationRecord | null,
): RegistrationStage | undefined | null
export function useRegistrationStage(
  record: PendingRegistrationRecord | null,
): RegistrationStage | undefined | null {
  const own = useStageReads()
  return record ? readRegistrationStage(own, record) : null
}

/** `openRegistration`, kept current. */
export function useOpenRegistration(): OpenRegistration | null {
  return openRegistration(useStageReads())
}

/** `registrationTagConfirmed`, kept current. True without a record: nothing is left to choose. */
export function useRegistrationTagConfirmed(record: PendingRegistrationRecord | null): boolean {
  const own = useStageReads()
  return record ? registrationTagConfirmed(own, record) : true
}

/** `registrationTagChangeable`, kept current. */
export function useRegistrationTagChangeable(): boolean {
  return registrationTagChangeable(useStageReads())
}
