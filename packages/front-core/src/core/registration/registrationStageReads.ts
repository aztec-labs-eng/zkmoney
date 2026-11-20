/**
 * Where a registration stands: `registrationStage` over a session's own stores. Surfaces that decide
 * whether to ask for the deposit, show progress or step aside read it here, and combine it with the
 * facts a stage does not cover.
 */
import type { Loaded } from "../../engine/store/recordSource"
import {
  registrationAddressPublished,
  routeConfirmsTag,
  type PendingRegistrationRecord,
} from "../../engine/registration/registrationRecord"
import { currentRegistration } from "../../engine/registration/registrations"
import type { RecordSet } from "../../engine/store/persistentStore"
import type { SipaDeposit, SipaDeposits } from "../../engine/deposits/sipaDeposits"
import { derived, type ReadonlyStore } from "../../engine/store/store"
import {
  depositOwed,
  registrationStage,
  type FundingBurn,
  type RegistrationStage,
} from "../services/registration/registrationStage"

/** What a stage reads: the session's deposits and withdrawals. */
export interface StageReads {
  sipaDeposits: Pick<SipaDeposits, "view">
  withdrawals: { list: ReadonlyStore<Loaded<FundingBurn>> }
}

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
  const deposits = own.sipaDeposits.view.get()
  if (burns) return stageOf(record, deposits, { records: burns, hydrated: true })
  if (!deposits.loaded || deposits.failed) return undefined
  return stageOf(record, deposits, own.withdrawals.list.get())
}

function stageOf(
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

/**
 * Whether a registration still has funds to move, from the address it shows until its deposit is
 * credited, over one session's records. Read off the record alone, so a signup reloaded before it
 * saved the wallet identity still has one. The deposit sync runs on signup for that long.
 */
export function registrationCustody(
  registrations: ReadonlyStore<RecordSet<PendingRegistrationRecord>>,
  deposits: ReadonlyStore<RecordSet<SipaDeposit>>,
  withdrawals: ReadonlyStore<Loaded<FundingBurn>>,
): ReadonlyStore<boolean> {
  return derived([registrations, deposits, withdrawals], (records, view, list) => {
    // Records that cannot be read may hold funds in flight.
    if (records.failed) return true
    const record = currentRegistration(records.records)
    if (!record) return false
    const stage = view.loaded && !view.failed ? stageOf(record, view, list) : undefined
    return stage !== "registered" && stage !== "failed"
  })
}

/**
 * Whether the user settled on this registration's tag. The ClaimFPC's broadcast rail sponsors one
 * broadcast per L1 account, ever, so an address is broadcast only once its tag is final, and from
 * then on the tag cannot change.
 */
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
  // Random and paid tags wait on the user: keep or swap, and register or verify as a past user.
  return record.tagConfirmed === true || routeConfirmsTag(record.route)
}
