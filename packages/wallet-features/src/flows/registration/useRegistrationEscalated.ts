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

function useRegistrationReads({
  registrations,
}: Pick<Session, "registrations">): RegistrationReads {
  useStore(registrations.view)
  return registrations
}

export function useTagPresentationPending(
  session: Pick<Session, "registrations" | "identity">,
): boolean {
  const registrations = useRegistrationReads(session)
  return isTagPresentationPending(registrations, useStore(session.identity).value)
}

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

export function useRegistrationPublishStalled(
  session: Pick<Session, "registrations"> & { page: Pick<Page, "wallClock"> },
  record: PendingRegistrationRecord | null,
): boolean {
  const escalated = useRegistrationEscalated(session)
  return record !== null && !record.broadcast && escalated
}
