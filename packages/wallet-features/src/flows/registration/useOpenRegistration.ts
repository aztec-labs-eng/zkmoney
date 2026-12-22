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

function useStageReads(session: OpenRegistrationReads): OpenRegistrationReads {
  useStore(session.registrations.view)
  useStore(session.sipaDeposits.view)
  useStore(session.withdrawals.list)
  useStore(session.identity)
  return session
}

export function useRegistrationDepositOwed(session: OpenRegistrationReads): boolean {
  return registrationDepositOwed(useStageReads(session))
}

export function useNameClaimPending(session: OpenRegistrationReads): boolean {
  return nameClaimPending(useStageReads(session))
}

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

export function useOpenRegistration(session: OpenRegistrationReads): OpenRegistration | null {
  return openRegistration(useStageReads(session))
}

export function useRegistrationTagConfirmed(
  session: OpenRegistrationReads,
  record: PendingRegistrationRecord | null,
): boolean {
  const own = useStageReads(session)
  return record ? registrationTagConfirmed(own, record) : true
}

export function useRegistrationTagChangeable(session: OpenRegistrationReads): boolean {
  return registrationTagChangeable(useStageReads(session))
}
