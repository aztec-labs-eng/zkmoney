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
  type RegistrationRecovery,
  type RegistrationTerms,
} from "@obsidion/front-core/headless"
import type { ActionVerdict } from "../../actionGate"
import { admittedIn } from "../../registration/admission"
import {
  openRegistration,
  type OpenRegistration,
  type OpenRegistrationReads,
} from "./openRegistration"

export interface OwedRegistration {
  record: PendingRegistrationRecord
  /**
   * The registration needs attention the deposit screen cannot give: a stalled publish, a refund, a
   * funded admission or a ticket sign-up. The pending step resolves it first. Paused registrations
   * stay the deposit screen's, which shows its target paused.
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
  },
): OwedRegistration | null {
  if (!record) return null
  const { terms, stalled, admitted, refunded } = reads
  const needsCheck =
    // A link's claim funds a ticket signup: the pending step owns it.
    isTicketSignup(terms ?? undefined) ||
    stalled ||
    // Only a funded record's admission asks for the check: the screen spots the deposit first.
    (admitted && record.phase === "funded") ||
    refunded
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

/**
 * Where a way into the deposit leads: Home, with its deposit sheet open, for an owed registration
 * the sheet asks for; the pending step that resolves one that needs a check; the deposit page with
 * nothing owed. The deposit page never shows an owed registration.
 */
export function selectDepositRoute(
  owed: OwedRegistration | null,
): "/" | "/deposit" | `/claim/${string}` {
  if (!owed) return "/deposit"
  return selectDepositEntry(owed, owed.record, true) ? "/" : `/claim/${owed.record.tag}`
}

/**
 * What a way into the deposit shows: `wait` while it can't tell yet, the deposit `screen`, or a
 * redirect `to` a page, with the deposit sheet opened over Home for `sheet`. The deposit page
 * waits on the open registration's `stageUnread`, then goes where `to` leads. Add money over a
 * page passes the deposit's `verdict`: it waits while the verdict is unread, sends any verdict but
 * open, or a route other than the deposit's, to the deposit page that shows what it waits on, then
 * waits on the stage.
 */
export type DepositShow = "wait" | "screen" | { to: string; sheet?: true }

export function selectDepositShow({
  to,
  stageUnread,
  verdict,
}: {
  to: ReturnType<typeof selectDepositRoute>
  stageUnread: boolean
  verdict?: ActionVerdict
}): DepositShow {
  if (verdict === undefined) {
    if (stageUnread) return "wait"
    if (to === "/") return { to, sheet: true }
    return to === "/deposit" ? "screen" : { to }
  }
  if (verdict === "holding" || verdict === "checking") return "wait"
  if (verdict !== "open" || to !== "/deposit") return { to: "/deposit" }
  return stageUnread ? "wait" : "screen"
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
      const terms = claimRecord(records, record.account, record.tag)?.terms ?? null
      const reads = {
        terms,
        // Money sent to an address nobody published is not swept until the claim is.
        stalled: !record.broadcast && registrationUiState(record, now) === "escalated",
        admitted: admittedIn(rules, deposits, record),
        refunded: own.registrationRecovery.refunded(record),
      }
      return owedRegistration(record, reads)
    },
    (a, b) => a?.record === b?.record && a?.needsCheck === b?.needsCheck,
  )
}
