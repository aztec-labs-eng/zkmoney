/**
 * Where a registration stands, read off the session's own stores: front-core's `registrationStage`
 * over its deposits and withdrawals. The pending entry reads it, and so do the screens that decide
 * whether to ask for the deposit, show progress or step aside.
 */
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

/** What a stage reads: the session's deposits and withdrawals. */
export type StageReads = Pick<Session, "sipaDeposits" | "withdrawals">

/**
 * Undefined until the session's deposits load, and while its withdrawals load and the stage would
 * read `reserved`: a funding burn may be among them. A caller passing `burns` passes loaded ones,
 * and reads the deposits as they are.
 */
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

/** `readRegistrationStage` over the deposits and withdrawals the **Session** holds. */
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

/** The stage over loaded deposits: undefined while it would read `reserved` and the burns load. */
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
