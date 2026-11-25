/** Where the open registration stands, kept current over the session the view runs in. */
import type { PendingRegistrationRecord, RegistrationStage } from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"
import {
  nameClaimPending,
  openRegistration,
  registrationDepositOwed,
  registrationTagChangeable,
  registrationTagConfirmed,
  type OpenRegistration,
  type OpenRegistrationReads,
} from "./openRegistration"
import { readRegistrationStage } from "./registrationStage"

/** Re-renders on every store a stage reads, over the session the view runs in, and returns it. */
function useStageReads(session: OpenRegistrationReads): OpenRegistrationReads {
  useStore(session.registrations.view)
  useStore(session.sipaDeposits.view)
  useStore(session.withdrawals.list)
  useStore(session.identity)
  return session
}

/** `registrationDepositOwed`, kept current. */
export function useRegistrationDepositOwed(session: OpenRegistrationReads): boolean {
  return registrationDepositOwed(useStageReads(session))
}

/** `nameClaimPending`, kept current. */
export function useNameClaimPending(session: OpenRegistrationReads): boolean {
  return nameClaimPending(useStageReads(session))
}

/** `readRegistrationStage` for one record, kept current. Null without a record. */
export function useRegistrationStage(
  session: OpenRegistrationReads,
  record: PendingRegistrationRecord,
): RegistrationStage | undefined
export function useRegistrationStage(
  session: OpenRegistrationReads,
  record: PendingRegistrationRecord | null,
): RegistrationStage | undefined | null
export function useRegistrationStage(
  session: OpenRegistrationReads,
  record: PendingRegistrationRecord | null,
): RegistrationStage | undefined | null {
  const own = useStageReads(session)
  return record ? readRegistrationStage(own, record) : null
}

/** `openRegistration`, kept current. */
export function useOpenRegistration(session: OpenRegistrationReads): OpenRegistration | null {
  return openRegistration(useStageReads(session))
}

/** `registrationTagConfirmed`, kept current. True without a record: nothing is left to choose. */
export function useRegistrationTagConfirmed(
  session: OpenRegistrationReads,
  record: PendingRegistrationRecord | null,
): boolean {
  const own = useStageReads(session)
  return record ? registrationTagConfirmed(own, record) : true
}

/** `registrationTagChangeable`, kept current. */
export function useRegistrationTagChangeable(session: OpenRegistrationReads): boolean {
  return registrationTagChangeable(useStageReads(session))
}
