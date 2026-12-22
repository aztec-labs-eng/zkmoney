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
  needsCheck: boolean
}

export const owedRecord = (open: OpenRegistration | null): PendingRegistrationRecord | null =>
  open?.stage !== undefined && depositOwed(open.stage) ? open.record : null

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
    isTicketSignup(terms ?? undefined) ||
    stalled ||
    (admitted && record.phase === "funded") ||
    refunded
  return { record, needsCheck }
}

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

export function selectDepositRoute(
  owed: OwedRegistration | null,
): "/" | "/deposit" | `/claim/${string}` {
  if (!owed) return "/deposit"
  return selectDepositEntry(owed, owed.record, true) ? "/" : `/claim/${owed.record.tag}`
}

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
        stalled: !record.broadcast && registrationUiState(record, now) === "escalated",
        admitted: admittedIn(rules, deposits, record),
        refunded: own.registrationRecovery.refunded(record),
      }
      return owedRegistration(record, reads)
    },
    (a, b) => a?.record === b?.record && a?.needsCheck === b?.needsCheck,
  )
}
