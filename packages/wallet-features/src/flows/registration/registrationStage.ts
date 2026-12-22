import {
  registrationStage,
  type FundingBurn,
  type Loaded,
  type PendingRegistrationRecord,
  type RecordSet,
  type RegistrationStage,
  type Session,
  type SipaDeposit,
} from "@obsidion/front-core/headless"

export type StageReads = Pick<Session, "sipaDeposits" | "withdrawals">

export function readRegistrationStage(
  own: StageReads,
  record: PendingRegistrationRecord,
): RegistrationStage | undefined
export function readRegistrationStage(
  own: StageReads,
  record: PendingRegistrationRecord,
  burns: readonly FundingBurn[],
): RegistrationStage
export function readRegistrationStage(
  own: StageReads,
  record: PendingRegistrationRecord,
  burns?: readonly FundingBurn[],
): RegistrationStage | undefined {
  return stageIn(record, own.sipaDeposits.view.get(), own.withdrawals.list.get(), burns)
}

export function stageIn(
  record: PendingRegistrationRecord,
  deposits: RecordSet<SipaDeposit>,
  list: Loaded<FundingBurn>,
  burns?: readonly FundingBurn[],
): RegistrationStage | undefined {
  if (burns) return stageOf(record, deposits, { records: burns, hydrated: true })
  if (!deposits.loaded || deposits.failed) return undefined
  return stageOf(record, deposits, list)
}

export function stageOf(
  record: PendingRegistrationRecord,
  deposits: RecordSet<SipaDeposit>,
  list: Loaded<FundingBurn>,
): RegistrationStage | undefined {
  const id = record.sipaAddress.toLowerCase()
  const stage = registrationStage(record, {
    deposit: deposits.records.find((d) => d.sipaAddress.toLowerCase() === id) ?? null,
    burns: list.records,
  })
  return stage === "reserved" && !list.hydrated ? undefined : stage
}
