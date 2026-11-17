/**
 * The open registration the wallet's screens read, over front-core's stage reads, and the hooks
 * that keep each read current.
 */
import {
  currentRegistration,
  depositOwed,
  derived,
  loadedRegistrations,
  readRegistrationStage,
  registrationTagConfirmed,
  useStore,
  type FundingBurn,
  type PendingRegistrationRecord,
  type ReadonlyStore,
  type RegistrationStage,
} from "@obsidion/front-core"
import { useSession, type Session } from "../../session/session"
import { isTagPresentationPending } from "./webRegistration"

/** What the open registration reads. */
export type RegistrationReads = Pick<
  Session,
  "sipaDeposits" | "withdrawals" | "registrations" | "identity"
>

/** The open registration, or `failed` while the records cannot be read: never none. */
export type OpenRegistration =
  | {
      record: PendingRegistrationRecord
      /** Undefined until it is known (`readRegistrationStage`). */
      stage: RegistrationStage | undefined
      failed?: undefined
    }
  | { failed: true; record?: undefined; stage?: undefined }

/** The registration behind the tag the active wallet still presents as pending. */
export function openRegistration(
  own: RegistrationReads,
  burns?: readonly FundingBurn[],
): OpenRegistration | null {
  const identity = own.identity.get().value
  if (identity && own.registrations.view.get().failed) return { failed: true }
  const record = currentRegistration(loadedRegistrations(own.registrations))
  if (!identity || !isTagPresentationPending(own.registrations, identity) || !record) return null
  if (record.l2Address.toLowerCase() !== identity.address.toLowerCase()) return null
  return {
    record,
    stage: burns ? readRegistrationStage(own, record, burns) : readRegistrationStage(own, record),
  }
}

/** Re-renders on every store a stage reads, over the session the view runs in, and returns it. */
function useStageReads(): RegistrationReads {
  const session = useSession()
  useStore(session.registrations.view)
  useStore(session.sipaDeposits.view)
  useStore(session.withdrawals.list)
  useStore(session.identity)
  return session
}

/** `openRegistration`, kept current over the stores a stage reads. */
export const openRegistrationView = (
  own: RegistrationReads,
): ReadonlyStore<OpenRegistration | null> =>
  derived([own.registrations.view, own.sipaDeposits.view, own.withdrawals.list, own.identity], () =>
    openRegistration(own),
  )

/** Whether the active wallet owes its registration deposit: the gate that sends an action to the
 *  deposit screen instead. */
export const depositOwedOf = (open: OpenRegistration | null): boolean =>
  open?.stage !== undefined && depositOwed(open.stage)

/** Whether the active wallet's tag is not yet claimed on L1; balance and activity wait for it. */
export const claimPendingOf = (open: OpenRegistration | null): boolean =>
  open !== null &&
  open.stage !== "crediting" &&
  open.stage !== "registered" &&
  open.stage !== "failed"

/** {@link depositOwedOf}, kept current. */
export function useRegistrationDepositOwed(): boolean {
  return depositOwedOf(openRegistration(useStageReads()))
}

/** {@link claimPendingOf}, kept current. */
export function useNameClaimPending(): boolean {
  return claimPendingOf(openRegistration(useStageReads()))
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

// ── Tag confirmation ────────────────────────────────────────────────────────────

/** `registrationTagConfirmed`, kept current. True without a record: nothing is left to choose. */
export function useRegistrationTagConfirmed(record: PendingRegistrationRecord | null): boolean {
  const own = useStageReads()
  return record ? registrationTagConfirmed(own, record) : true
}

/** Whether the active wallet may still change its tag: the deposit is owed and the tag not final. */
export function useRegistrationTagChangeable(): boolean {
  const own = useStageReads()
  const open = openRegistration(own)
  return (
    open?.stage !== undefined &&
    depositOwed(open.stage) &&
    !registrationTagConfirmed(own, open.record)
  )
}
