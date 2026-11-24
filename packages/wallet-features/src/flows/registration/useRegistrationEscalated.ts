/** The hooks that re-render tag surfaces on the session's registrations. */
import {
  currentRegistration,
  isTagPresentationPending,
  loadedRegistrations,
  registrationUiState,
  type PendingRegistrationRecord,
  type Page,
  type RegistrationReads,
  type Session,
} from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"

/** Re-renders on the records of the session the view runs in, and reads them. */
function useRegistrationReads({
  registrations,
}: Pick<Session, "registrations">): RegistrationReads {
  useStore(registrations.view)
  return registrations
}

/** Render-level gate for home/deposit tag surfaces; also gates DepositScreen's mount effects. */
export function useTagPresentationPending(
  session: Pick<Session, "registrations" | "identity">,
): boolean {
  const registrations = useRegistrationReads(session)
  return isTagPresentationPending(registrations, useStore(session.identity).value)
}

/**
 * True once the open record is past the silent-retry bounds. Background ticks are detection-only
 * from here, so the claiming copy must stop reading as "any moment now" and steer to the pending
 * step's manual retry.
 */
export function useRegistrationEscalated(
  session: Pick<Session, "registrations"> & { page: Pick<Page, "wallClock"> },
): boolean {
  const registrations = useRegistrationReads(session)
  const { wallClock } = session.page
  const now = useStore(wallClock)
  return (
    registrationUiState(currentRegistration(loadedRegistrations(registrations)), now) ===
    "escalated"
  )
}

/**
 * True for an open record whose address the relayer never heard about and whose background driver
 * has stopped re-sending it. Only the pending step's forced retry publishes it now, so no surface
 * may ask for a deposit at it: money sent there is not swept until the claim is published.
 */
export function useRegistrationPublishStalled(
  session: Pick<Session, "registrations"> & { page: Pick<Page, "wallClock"> },
  record: PendingRegistrationRecord | null,
): boolean {
  const escalated = useRegistrationEscalated(session)
  return record !== null && !record.broadcast && escalated
}
