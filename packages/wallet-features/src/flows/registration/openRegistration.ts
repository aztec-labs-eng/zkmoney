/**
 * The wallet's read of where a registration stands: front-core's `registrationStage` over the
 * wallet's own stores. Surfaces that decide whether to ask for the deposit, show progress or step
 * aside read it here, and combine it with the facts a stage does not cover.
 */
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

/** What the open registration reads. */
export type OpenRegistrationReads = StageReads & Pick<Session, "registrations" | "identity">

/** The open registration, or `failed` while the records cannot be read: never none. */
export type OpenRegistration =
  | {
      record: PendingRegistrationRecord
      /** Undefined until it is known (`readRegistrationStage`). */
      stage: RegistrationStage | undefined
      failed?: undefined
    }
  | { failed: true; record?: undefined; stage?: undefined }

/** What the open registration reads, as the **Session**'s **Stores** hold it. */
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

/** The registration behind the tag the active wallet still presents as pending. */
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

/** Whether the active wallet owes its registration deposit: the gate that sends an action to the
 *  deposit screen instead. */
export function registrationDepositOwed(own: OpenRegistrationReads): boolean {
  return depositOwedOf(valuesOf(own))
}

function depositOwedOf(values: OpenRegistrationValues): boolean {
  const open = openRegistrationOf(values)
  return open?.stage !== undefined && depositOwed(open.stage)
}

/** `registrationDepositOwed`, kept current: false until the registrations load. */
export const registrationOwed = (own: OpenRegistrationReads): ReadonlyStore<boolean> =>
  derived(
    [own.identity, own.registrations.view, own.sipaDeposits.view, own.withdrawals.list],
    ({ value: identity }, registrations, deposits, list) =>
      (registrations.loaded || registrations.failed) &&
      depositOwedOf({ identity, registrations, deposits, list }),
  )

/**
 * Whether Home has no registration whose deposit sheet it could show: the wallet is entered and its
 * records are read, yet none is open, they can't be read, or it failed. Unknown reads false.
 */
export const registrationGone = (own: OpenRegistrationReads): ReadonlyStore<boolean> =>
  derived(
    [own.identity, own.registrations.view, own.sipaDeposits.view, own.withdrawals.list],
    ({ value: identity }, registrations, deposits, list) => {
      if (!identity || !(registrations.loaded || registrations.failed)) return false
      const open = openRegistrationOf({ identity, registrations, deposits, list })
      return open === null || open.failed === true || open.stage === "failed"
    },
  )

/**
 * Whether the wallet is entered, its records are read and its tag is registered: no registration
 * is open, or the open one has registered. False while anything is unread or a registration failed.
 */
export const accountActivated = (own: OpenRegistrationReads): ReadonlyStore<boolean> =>
  derived(
    [own.identity, own.registrations.view, own.sipaDeposits.view, own.withdrawals.list],
    ({ value: identity }, registrations, deposits, list) => {
      if (!identity || !registrations.loaded) return false
      const open = openRegistrationOf({ identity, registrations, deposits, list })
      return open === null || (open.failed !== true && open.stage === "registered")
    },
  )

/** Whether the active wallet's tag is not yet claimed on L1; balance and activity wait for it. */
export function nameClaimPending(own: OpenRegistrationReads): boolean {
  const open = openRegistration(own)
  return (
    open !== null &&
    open.stage !== "crediting" &&
    open.stage !== "registered" &&
    open.stage !== "failed"
  )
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

// ── Tag confirmation ────────────────────────────────────────────────────────────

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

/** Whether the active wallet may still change its tag: the deposit is owed and the tag not final. */
export function registrationTagChangeable(own: OpenRegistrationReads): boolean {
  const open = openRegistration(own)
  return (
    open?.stage !== undefined &&
    depositOwed(open.stage) &&
    !registrationTagConfirmed(own, open.record)
  )
}
