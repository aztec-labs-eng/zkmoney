import { depositOwed, useStore, type PendingRegistrationRecord } from "@obsidion/front-core"
import { getConfig } from "../../config/env"
import { useDepositAdmission } from "../registration/admission"
import { ticketActivation } from "../paylink/ticketContinuation"
import { useOpenRegistration } from "../registration/openRegistration"
import { useRegistrationRefunded } from "../registration/registrationQuoteRecovery"
import {
  quoteExpired,
  signedWithoutSchedule,
  useRegistrationTerms,
} from "../registration/registrationTerms"
import { useRegistrationPublishStalled } from "../registration/webRegistration"
import { session } from "../../session/session"

export interface OwedRegistration {
  record: PendingRegistrationRecord
  /** The deposit screen cannot ask for this deposit: the pending step resolves it first. */
  needsCheck: boolean
}

/** The open registration while it owes its deposit, null otherwise. */
export function useOwedRegistration(): OwedRegistration | null {
  const open = useOpenRegistration()
  const record = open?.stage !== undefined && depositOwed(open.stage) ? open.record : null
  const terms = useRegistrationTerms(record?.account, record?.tag)
  const stalled = useRegistrationPublishStalled(record)
  const admitted = useDepositAdmission(record)
  const refunded = useRegistrationRefunded(record)
  const burns = useStore(session().withdrawals.list)
  // Unknown while the withdrawals load: a ticket's burn may already fund it.
  if (!record || !burns.hydrated) return null
  const nowMs = Date.now()
  const needsCheck =
    record.l1ChainId !== getConfig().l1ChainId ||
    ticketActivation(record, terms, burns.records, nowMs) !== null ||
    quoteExpired(terms, nowMs) ||
    signedWithoutSchedule(terms) ||
    stalled ||
    // Only a funded record's admission asks for the check: the screen spots the deposit first.
    (admitted && record.phase === "funded") ||
    refunded
  return { record, needsCheck }
}
