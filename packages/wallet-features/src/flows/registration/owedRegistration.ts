/** The open registration while it owes its deposit, and whether the deposit screen may ask for it. */
import {
  claimRecord,
  depositOwed,
  derived,
  isTicketSignup,
  quoteExpired,
  registrationUiState,
  selectSipaDeposit,
  type Page,
  type PendingRegistrationRecord,
  type ReadonlyStore,
  type RegistrationRecovery,
  type RegistrationTerms,
} from "@obsidion/front-core/headless"
import { admittedIn } from "../../registration/admission"
import { selectRegistrationAddressWithheld } from "../../registration/registrationAddress"
import { signedWithoutSchedule } from "../../registration/registrationAsk"
import {
  openRegistration,
  type OpenRegistration,
  type OpenRegistrationReads,
} from "./openRegistration"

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
    /** Its address waits on its broadcast before any surface offers it. */
    withheld: boolean
  },
  nowMs: number,
): OwedRegistration | null {
  if (!record) return null
  const { terms, stalled, admitted, refunded, withheld } = reads
  const needsCheck =
    // A link's claim funds a ticket signup: the pending step owns it.
    isTicketSignup(terms ?? undefined) ||
    quoteExpired(terms, nowMs) ||
    signedWithoutSchedule(terms) ||
    stalled ||
    // Only a funded record's admission asks for the check: the screen spots the deposit first.
    (admitted && record.phase === "funded") ||
    refunded ||
    // The pending step says the address waits; the deposit screen would offer it.
    withheld
  return { record, needsCheck }
}

export type OwedRegistrationReads = OpenRegistrationReads & {
  registrationRecovery: Pick<RegistrationRecovery, "refunded">
  page: Pick<Page, "wallClock" | "platform">
}

/**
 * `owedRegistration` over the open registration, kept current. It decides at the **Page**'s wall
 * clock, the clock the registration's ask lapses on, so the deposit screen and its target agree.
 */
export function owedRegistrationStore(
  own: OwedRegistrationReads,
): ReadonlyStore<OwedRegistration | null> {
  const { registrations, sipaDeposits, withdrawals, identity, page } = own
  const rules = page.platform.registrationAsks.admissionRules
  return derived(
    [registrations.view, sipaDeposits.view, withdrawals.list, identity, page.wallClock],
    ({ records }, deposits, _list, _identity, now) => {
      const record = owedRecord(openRegistration(own))
      if (!record) return null
      const reads = {
        terms: claimRecord(records, record.account, record.tag)?.terms ?? null,
        // Money sent to an address nobody published is not swept until the claim is.
        stalled: !record.broadcast && registrationUiState(record, now) === "escalated",
        admitted: admittedIn(rules, deposits, record),
        refunded: own.registrationRecovery.refunded(record),
        withheld: selectRegistrationAddressWithheld(
          record,
          selectSipaDeposit(deposits, record.sipaAddress),
        ),
      }
      return owedRegistration(record, reads, now)
    },
    (a, b) => a?.record === b?.record && a?.needsCheck === b?.needsCheck,
  )
}
