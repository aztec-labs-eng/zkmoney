import type { RegistrationSchedule } from "@obsidion/core/types"
import type { WalletIdentity } from "../account/identity"
import type { SipaDeposit, SipaDeposits } from "../deposits/sipaDeposits"
import type { QueryEntry } from "../runtime/query"
import type { Session } from "../session/session"
import type { RecordSet } from "../store/persistentStore"
import { liveStore } from "../store/liveStore"
import { derived, type ReadonlyStore } from "../store/store"
import {
  isTicketSignup,
  registrationUiState,
  type PendingRegistrationRecord,
  type RegistrationTerms,
} from "./registrationRecord"
import {
  loadedRecordsOf,
  tagPresentationPendingOf,
  registrationAddressPublished,
} from "./registrationReads"
import { currentRegistration } from "./registrations"
import { claimRecord, quoteExpired } from "./registrationTerms"

export function openRegistrationRecord(
  own: Pick<Session, "registrations" | "identity">,
): PendingRegistrationRecord | null {
  return openRegistrationRecordOf(own.registrations.view.get(), own.identity.get().value)
}

export function openRegistrationRecordOf(
  registrations: RecordSet<PendingRegistrationRecord>,
  identity: WalletIdentity | null,
): PendingRegistrationRecord | null {
  if (!identity || registrations.failed) return null
  const record = currentRegistration(loadedRecordsOf(registrations))
  if (!tagPresentationPendingOf(registrations, identity) || !record) return null
  if (record.l2Address.toLowerCase() !== identity.address.toLowerCase()) return null
  return record
}

export interface RegistrationAskFacts {
  record: PendingRegistrationRecord
  terms: RegistrationTerms | null
  deposit: SipaDeposit | undefined
  published: boolean
  chainSchedule: RegistrationSchedule | null | undefined
}

export interface RegistrationAskReads extends Pick<Session, "registrations" | "identity"> {
  sipaDeposits: Pick<SipaDeposits, "view">
  wallClock: ReadonlyStore<number>
  registrationSchedule: QueryEntry<RegistrationSchedule | null>
  railWatch: ReadonlyStore<unknown>
  readsSchedule(terms: RegistrationTerms | null): boolean
}

type OpenAsk = Omit<RegistrationAskFacts, "chainSchedule">

const sameOpenAsk = (a: OpenAsk | null, b: OpenAsk | null) =>
  a === b ||
  (a !== null &&
    b !== null &&
    a.record === b.record &&
    a.terms === b.terms &&
    a.deposit === b.deposit &&
    a.published === b.published)

export function registrationAsk(
  reads: RegistrationAskReads,
): ReadonlyStore<RegistrationAskFacts | null> {
  const { registrations, identity, sipaDeposits, wallClock, registrationSchedule, railWatch } =
    reads
  const open = derived(
    [registrations.view, identity, sipaDeposits.view, wallClock],
    (_view, _identity, deposits, now): OpenAsk | null => {
      const record = openRegistrationRecord(reads)
      if (!record) return null
      if (!record.broadcast && registrationUiState(record, now) === "escalated") return null
      const terms =
        claimRecord(registrations.view.get().records, record.account, record.tag)?.terms ?? null
      if (quoteExpired(terms, now) || isTicketSignup(terms ?? undefined)) return null
      const key = record.sipaAddress.toLowerCase()
      return {
        record,
        terms,
        deposit: deposits.records.find((r) => r.sipaAddress.toLowerCase() === key),
        published: registrationAddressPublished(record),
      }
    },
    sameOpenAsk,
  )
  const readsSchedule = derived([open], (o) => o !== null && reads.readsSchedule(o.terms))
  const chainSchedule = derived([followWhile(readsSchedule, registrationSchedule)], (s) =>
    s?.status === "ready" ? s.value : undefined,
  )
  const watched = followWhile(
    derived([open], (o) => o !== null),
    railWatch,
  )
  return derived(
    [open, chainSchedule, watched],
    (o, schedule): RegistrationAskFacts | null => o && { ...o, chainSchedule: schedule },
    (a, b) => sameOpenAsk(a, b) && a?.chainSchedule === b?.chainSchedule,
  )
}

function followWhile<T>(gate: ReadonlyStore<boolean>, source: ReadonlyStore<T>) {
  return liveStore<T | undefined>(undefined, {
    whileSubscribed(set) {
      let off: (() => void) | undefined
      const follow = () => {
        if (!gate.get()) {
          off?.()
          off = undefined
          return set(undefined)
        }
        off ??= source.subscribe(follow)
        set(source.get())
      }
      const offGate = gate.subscribe(follow)
      follow()
      return () => {
        offGate()
        off?.()
      }
    },
  })
}
