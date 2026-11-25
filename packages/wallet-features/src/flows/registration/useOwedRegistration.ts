import type { Page, RegistrationRecovery, Session } from "@obsidion/front-core/headless"
import { owedRecord, owedRegistration, type OwedRegistration } from "./owedRegistration"
import { useDepositAdmission } from "./useDepositAdmission"
import { useOpenRegistration } from "./useOpenRegistration"
import { useRegistrationPublishStalled } from "./useRegistrationEscalated"
import { useRegistrationRefunded } from "./useRegistrationRefunded"
import { useRegistrationTerms } from "./useRegistrationTerms"

/** The open registration while it owes its deposit, null otherwise. */
export function useOwedRegistration(
  session: Pick<Session, "registrations" | "sipaDeposits" | "withdrawals" | "identity" | "page"> & {
    registrationRecovery: RegistrationRecovery
    page: Pick<Page, "platform" | "wallClock">
  },
): OwedRegistration | null {
  const record = owedRecord(useOpenRegistration(session))
  const terms = useRegistrationTerms(session, record?.account, record?.tag)
  const stalled = useRegistrationPublishStalled(session, record)
  const admitted = useDepositAdmission(session, record)
  const refunded = useRegistrationRefunded(session, record)
  return owedRegistration(record, { terms, stalled, admitted, refunded }, session.page.now())
}
