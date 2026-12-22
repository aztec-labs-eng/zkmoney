import {
  currentRegistration,
  depositOwed,
  derived,
  routeConfirmsTag,
  type FundingBurn,
  type Loaded,
  type PendingRegistrationRecord,
  type ReadonlyStore,
  type RecordSet,
  type RegistrationStage,
  type SipaDeposit,
  type Session,
  type WalletIdentity,
  openRegistrationRecordOf,
  registrationAddressPublished,
} from "@obsidion/front-core/headless"
import { readRegistrationStage, stageIn, stageOf, type StageReads } from "./registrationStage"

export type OpenRegistrationReads = StageReads & Pick<Session, "registrations" | "identity">

export type OpenRegistration =
  | {
      record: PendingRegistrationRecord
      stage: RegistrationStage | undefined
      failed?: undefined
    }
  | { failed: true; record?: undefined; stage?: undefined }

interface OpenRegistrationValues {
  identity: WalletIdentity | null
  registrations: RecordSet<PendingRegistrationRecord>
  deposits: RecordSet<SipaDeposit>
  list: Loaded<FundingBurn>
}

const valuesOf = (own: OpenRegistrationReads): OpenRegistrationValues => ({
  identity: own.identity.get().value,
  registrations: own.registrations.view.get(),
  deposits: own.sipaDeposits.view.get(),
  list: own.withdrawals.list.get(),
})

export function openRegistration(
  own: OpenRegistrationReads,
  burns?: readonly FundingBurn[],
): OpenRegistration | null {
  return openRegistrationOf(valuesOf(own), burns)
}

function openRegistrationOf(
  { identity, registrations, deposits, list }: OpenRegistrationValues,
  burns?: readonly FundingBurn[],
): OpenRegistration | null {
  if (identity && registrations.failed) return { failed: true }
  const record = openRegistrationRecordOf(registrations, identity)
  if (!record) return null
  return { record, stage: stageIn(record, deposits, list, burns) }
}

export function registrationDepositOwed(own: OpenRegistrationReads): boolean {
  return depositOwedOf(valuesOf(own))
}

function depositOwedOf(values: OpenRegistrationValues): boolean {
  const open = openRegistrationOf(values)
  return open?.stage !== undefined && depositOwed(open.stage)
}

export const registrationOwed = (own: OpenRegistrationReads): ReadonlyStore<boolean> =>
  derived(
    [own.identity, own.registrations.view, own.sipaDeposits.view, own.withdrawals.list],
    ({ value: identity }, registrations, deposits, list) =>
      (registrations.loaded || registrations.failed) &&
      depositOwedOf({ identity, registrations, deposits, list }),
  )

export const registrationGone = (own: OpenRegistrationReads): ReadonlyStore<boolean> =>
  derived(
    [own.identity, own.registrations.view, own.sipaDeposits.view, own.withdrawals.list],
    ({ value: identity }, registrations, deposits, list) => {
      if (!identity || !(registrations.loaded || registrations.failed)) return false
      const open = openRegistrationOf({ identity, registrations, deposits, list })
      return open === null || open.failed === true || open.stage === "failed"
    },
  )

export const accountActivated = (own: OpenRegistrationReads): ReadonlyStore<boolean> =>
  derived(
    [own.identity, own.registrations.view, own.sipaDeposits.view, own.withdrawals.list],
    ({ value: identity }, registrations, deposits, list) => {
      if (!identity || !registrations.loaded) return false
      const open = openRegistrationOf({ identity, registrations, deposits, list })
      return open === null || (open.failed !== true && open.stage === "registered")
    },
  )

export function nameClaimPending(own: OpenRegistrationReads): boolean {
  const open = openRegistration(own)
  return (
    open !== null &&
    open.stage !== "crediting" &&
    open.stage !== "registered" &&
    open.stage !== "failed"
  )
}

export function registrationCustody(
  registrations: ReadonlyStore<RecordSet<PendingRegistrationRecord>>,
  deposits: ReadonlyStore<RecordSet<SipaDeposit>>,
  withdrawals: ReadonlyStore<Loaded<FundingBurn>>,
): ReadonlyStore<boolean> {
  return derived([registrations, deposits, withdrawals], (records, view, list) => {
    if (records.failed) return true
    const record = currentRegistration(records.records)
    if (!record) return false
    const stage = view.loaded && !view.failed ? stageOf(record, view, list) : undefined
    return stage !== "registered" && stage !== "failed"
  })
}

export function registrationTagConfirmed(
  own: StageReads,
  record: PendingRegistrationRecord,
  burns?: readonly FundingBurn[],
): boolean {
  if (registrationAddressPublished(record)) return true
  const stage = burns
    ? readRegistrationStage(own, record, burns)
    : readRegistrationStage(own, record)
  if (stage !== undefined && !depositOwed(stage)) return true
  return record.tagConfirmed === true || routeConfirmsTag(record.route)
}

export function registrationTagChangeable(own: OpenRegistrationReads): boolean {
  const open = openRegistration(own)
  return (
    open?.stage !== undefined &&
    depositOwed(open.stage) &&
    !registrationTagConfirmed(own, open.record)
  )
}
