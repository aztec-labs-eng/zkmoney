/** The open registration while it owes its deposit, and whether the deposit screen may ask for it. */
import {
  depositOwed,
  isTicketSignup,
  quoteExpired,
  type PendingRegistrationRecord,
  type RegistrationTerms,
} from "@obsidion/front-core/headless"
import { signedWithoutSchedule } from "../../registration/registrationAsk"
import type { OpenRegistration } from "./openRegistration"

export interface OwedRegistration {
  record: PendingRegistrationRecord
  /** The deposit screen cannot ask for this deposit: the pending step resolves it first. */
  needsCheck: boolean
}

/** The open registration's record while it owes its deposit, null otherwise. */
export const owedRecord = (open: OpenRegistration | null): PendingRegistrationRecord | null =>
  open?.stage !== undefined && depositOwed(open.stage) ? open.record : null

/** What the deposit screen reads of the owed `record`, at `nowMs`; null without one. */
export function owedRegistration(
  record: PendingRegistrationRecord | null,
  reads: {
    terms: RegistrationTerms | null
    stalled: boolean
    admitted: boolean
    refunded: boolean
  },
  nowMs: number,
): OwedRegistration | null {
  if (!record) return null
  const { terms, stalled, admitted, refunded } = reads
  const needsCheck =
    // A link's claim funds a ticket signup: the pending step owns it.
    isTicketSignup(terms ?? undefined) ||
    quoteExpired(terms, nowMs) ||
    signedWithoutSchedule(terms) ||
    stalled ||
    // Only a funded record's admission asks for the check: the screen spots the deposit first.
    (admitted && record.phase === "funded") ||
    refunded
  return { record, needsCheck }
}
