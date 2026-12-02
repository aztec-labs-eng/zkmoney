/** The open registration while it owes its deposit, and whether the deposit screen may ask for it. */
import {
  claimRecord,
  depositOwed,
  derived,
  isTicketSignup,
  registrationUiState,
  type Page,
  type PendingRegistrationRecord,
  type ReadonlyStore,
  type RegistrationAskFacts,
  type RegistrationRecovery,
  type RegistrationTerms,
} from "@obsidion/front-core/headless"
import { admittedIn } from "../../registration/admission"
import { signedWithoutSchedule } from "../../registration/registrationAsk"
import {
  openRegistration,
  type OpenRegistration,
  type OpenRegistrationReads,
} from "./openRegistration"

export interface OwedRegistration {
  record: PendingRegistrationRecord
  /**
   * The registration needs attention the deposit screen cannot give: a stalled publish, a refund, a
   * funded admission, a ticket sign-up, or paused registrations that price nothing to ask. The
   * pending step resolves it first.
   */
  needsCheck: boolean
}

/** The open registration's record while it owes its deposit, null otherwise. */
export const owedRecord = (open: OpenRegistration | null): PendingRegistrationRecord | null =>
  open?.stage !== undefined && depositOwed(open.stage) ? open.record : null

/** What the deposit screen reads of the owed `record`; null without one. */
export function owedRegistration(
  record: PendingRegistrationRecord | null,
  reads: {
    terms: RegistrationTerms | null
    stalled: boolean
    admitted: boolean
    refunded: boolean
    /** Registrations are paused: the terms leave the price to a deployment that prices none. */
    paused: boolean
  },
): OwedRegistration | null {
  if (!record) return null
  const { terms, stalled, admitted, refunded, paused } = reads
  const needsCheck =
    // A link's claim funds a ticket signup: the pending step owns it.
    isTicketSignup(terms ?? undefined) ||
    stalled ||
    // Only a funded record's admission asks for the check: the screen spots the deposit first.
    (admitted && record.phase === "funded") ||
    refunded ||
    paused
  return { record, needsCheck }
}

/**
 * The way into `record` is the deposit screen's sheet: it is the owed registration and needs no
 * check. Before the wallet is `entered` nothing is owed yet, so a record awaiting its deposit enters
 * it, and a check it needs shows there. A ticket sign-up's link funds it on the pending step, which
 * resolves every other open record too.
 */
export function selectDepositEntry(
  owed: OwedRegistration | null,
  record: Pick<PendingRegistrationRecord, "sipaAddress" | "phase" | "terms"> | null,
  entered: boolean,
): boolean {
  if (record === null) return false
  if (!entered) return record.phase === "awaiting_deposit" && !isTicketSignup(record.terms)
  return (
    owed?.needsCheck === false &&
    owed.record.sipaAddress.toLowerCase() === record.sipaAddress.toLowerCase()
  )
}

export type OwedRegistrationReads = OpenRegistrationReads & {
  registrationRecovery: Pick<RegistrationRecovery, "refunded">
  /** The open registration's ask facts, which hold the schedule a claim signed without one reads. */
  registrationAsk: ReadonlyStore<RegistrationAskFacts | null>
  page: Pick<Page, "wallClock" | "platform">
}

/**
 * `owedRegistration` over the open registration, kept current. It decides at the **Page**'s wall
 * clock, the clock the registration's ask lapses on, so the deposit screen and its target agree.
 */
export function owedRegistrationStore(
  own: OwedRegistrationReads,
): ReadonlyStore<OwedRegistration | null> {
  const { registrations, sipaDeposits, withdrawals, identity, page, registrationAsk } = own
  const rules = page.platform.registrationAsks.admissionRules
  return derived(
    [
      registrations.view,
      sipaDeposits.view,
      withdrawals.list,
      identity,
      page.wallClock,
      registrationAsk,
    ],
    ({ records }, deposits, _list, _identity, now, facts) => {
      const record = owedRecord(openRegistration(own))
      if (!record) return null
      const terms = claimRecord(records, record.account, record.tag)?.terms ?? null
      const reads = {
        terms,
        // Money sent to an address nobody published is not swept until the claim is.
        stalled: !record.broadcast && registrationUiState(record, now) === "escalated",
        admitted: admittedIn(rules, deposits, record),
        refunded: own.registrationRecovery.refunded(record),
        paused:
          signedWithoutSchedule(terms) &&
          facts?.record.sipaAddress === record.sipaAddress &&
          facts.chainSchedule === null,
      }
      return owedRegistration(record, reads)
    },
    (a, b) => a?.record === b?.record && a?.needsCheck === b?.needsCheck,
  )
}
