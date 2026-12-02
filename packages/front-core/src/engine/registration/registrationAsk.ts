/**
 * What the open registration's ask is priced from, kept current for every surface that asks for its
 * deposit. The pricing itself is wallet-features' `selectRegistrationAsk`: Selectors that run in
 * Hermes call the same quote rules, so they stay there until they move to `@obsidion/core`.
 */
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

/**
 * The registration behind the tag the active wallet still presents as pending, null without one
 * or while the records cannot be read.
 */
export function openRegistrationRecord(
  own: Pick<Session, "registrations" | "identity">,
): PendingRegistrationRecord | null {
  return openRegistrationRecordOf(own.registrations.view.get(), own.identity.get().value)
}

/** `openRegistrationRecord` over the records and the identity the **Session** holds. */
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

/** What the open registration's ask is priced from. */
export interface RegistrationAskFacts {
  record: PendingRegistrationRecord
  /** The claim's stored terms, null when none were signed. */
  terms: RegistrationTerms | null
  /** The record's address as the rail holds it. */
  deposit: SipaDeposit | undefined
  /** Whether a surface may show the record's address: its broadcast landed. */
  published: boolean
  /**
   * The deployment's schedule, read only while the terms leave it to price the registration:
   * undefined while unread or not asked for, null where the deployment prices no registration.
   */
  chainSchedule: RegistrationSchedule | null | undefined
}

export interface RegistrationAskReads extends Pick<Session, "registrations" | "identity"> {
  sipaDeposits: Pick<SipaDeposits, "view">
  /** The page's wall clock: a quote that lapses drops its ask when it lapses. */
  wallClock: ReadonlyStore<number>
  registrationSchedule: QueryEntry<RegistrationSchedule | null>
  /**
   * The deposit rail's last pass, which reads L1 on the watch cadence while subscribed: followed
   * while an ask is open, so what its address holds shows within a few seconds.
   */
  railWatch: ReadonlyStore<unknown>
  /** Whether `terms` leave the deployment's schedule to price the registration. */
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

/**
 * The open registration's ask facts, null where the deposit surfaces send the user elsewhere: no
 * open registration, a publish that stalled, a quote that lapsed, or a link's ticket that pays it.
 */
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
      // Money sent to an address nobody published is not swept until the claim is.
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
  // `watched` is a source only to hold the rail's watch while an ask is open; its value is unused.
  return derived(
    [open, chainSchedule, watched],
    (o, schedule): RegistrationAskFacts | null => o && { ...o, chainSchedule: schedule },
    (a, b) => sameOpenAsk(a, b) && a?.chainSchedule === b?.chainSchedule,
  )
}

/** `source`, followed only while `gate` holds and someone subscribes: each read costs L1 calls. */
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
