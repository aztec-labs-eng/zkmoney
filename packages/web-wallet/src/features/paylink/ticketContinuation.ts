import { PendingRegistrationStore, type PendingRegistrationRecord } from "@obsidion/front-core"
import type { RegistrationSchedule } from "@obsidion/core/types"
import {
  loadRegistrationTerms,
  registrationOffer,
  signedSchedule,
  type RegistrationTerms,
} from "../onboarding/registrationTerms"
import { webStorage } from "../../platform/storage/WebStorageAdapter"
import { peekTicketSignup, type TicketSignupStash } from "./claimStash"
import { linkIdentity } from "./linkIdentity"

/** A blocked continuation keeps the link but offers no claim (see `RegistrationTerms.paylinkBlocked`). */
export type TicketSignupContinuation =
  | {
      stash: TicketSignupStash
      record: PendingRegistrationRecord
      blocked: false
      schedule: RegistrationSchedule
    }
  | { stash: TicketSignupStash; record: PendingRegistrationRecord; blocked: true }

/**
 * The stashed ticket signup these terms are bound to: the link whose ticket bought them, and no
 * other. A marker for a different link is another visitor's choice, never this registration's.
 */
export function boundTicketSignup(
  terms: RegistrationTerms | null | undefined,
): TicketSignupStash | null {
  const stash = peekTicketSignup()
  if (!stash || !terms?.paylinkId || terms.paylinkId !== linkIdentity(stash.fragment)) return null
  return stash
}

/** The link's ticket has been redeemed into a registration: the signup is past the point of return. */
export function ticketSignupCommitted(fragment: string): boolean {
  const record = PendingRegistrationStore.get(webStorage).current()
  const terms = loadRegistrationTerms(record?.account, record?.tag)
  return terms?.paylinkId !== undefined && terms.paylinkId === linkIdentity(fragment)
}

/**
 * The ticket-funded signup this account left at its review step: the stashed link is the one whose
 * ticket bought this account's open registration, which still waits for the claim's burn. Home then
 * claims with that burn, never as a plain claim that would credit the whole note and leave the name
 * unfunded. Any other stashed link, or a marker another signup left, is an ordinary claim.
 */
export function ticketSignupContinuation(
  fragment: string,
  l2Address: string | undefined,
): TicketSignupContinuation | null {
  const stash = peekTicketSignup()
  if (!stash || stash.fragment !== fragment || l2Address === undefined) return null
  const record = PendingRegistrationStore.get(webStorage).current(l2Address)
  if (!record || record.phase !== "awaiting_deposit" || record.fundedAt !== undefined) return null
  const terms = loadRegistrationTerms(record.account, record.tag)
  const offer = registrationOffer(terms)
  if (offer.funding !== "paylink" || offer.paylinkId !== linkIdentity(fragment)) return null
  if (offer.blocked) return { stash, record, blocked: true }
  const schedule = signedSchedule(terms)
  return schedule ? { stash, record, blocked: false, schedule } : null
}

/**
 * What an activation surface may do for a ticket-funded registration, decided before any price:
 *
 * - `submitted`: the burn is on its way to L1 (a withdrawal to the SIPA, or custody stamped), so
 *   the surface shows progress and never burns twice.
 * - `ready`: the bound link is on this tab, its terms are live and fundable and the SIPA is
 *   published, so the review may open.
 * - `blocked`: the last renewal quoted terms the link cannot pay. The link stays bound.
 * - `renew`: the terms lapsed or carry no schedule; the pending step's tick re-signs them.
 * - `unpublished`: the SIPA broadcast has not landed; the pending step retries it.
 * - `missing_link`: the bound link is not on this tab; the original link has to be reopened.
 *
 * Null for a registration no paylink funds.
 */
export type TicketActivation =
  | { state: "submitted" }
  | { state: "ready"; stash: TicketSignupStash; schedule: RegistrationSchedule }
  | { state: "blocked"; stash: TicketSignupStash | null }
  | { state: "renew"; stash: TicketSignupStash | null }
  | { state: "unpublished"; stash: TicketSignupStash | null }
  | { state: "missing_link" }

export function ticketActivation(
  record: PendingRegistrationRecord,
  terms: RegistrationTerms | null,
  withdrawals: readonly { recipient: string; phase: string }[],
  nowMs: number = Date.now(),
): TicketActivation | null {
  const offer = registrationOffer(terms)
  if (offer.funding !== "paylink") return null
  const sipa = record.sipaAddress.toLowerCase()
  const burning = withdrawals.some(
    (w) => w.recipient.toLowerCase() === sipa && w.phase !== "failed",
  )
  if (burning || record.fundedAt !== undefined || record.sweptAt !== undefined) {
    return { state: "submitted" }
  }
  const stash = boundTicketSignup(terms)
  if (offer.blocked) return { state: "blocked", stash }
  const schedule = signedSchedule(terms)
  const lapsed = terms !== null && terms.deadline > 0 && nowMs > terms.deadline * 1000
  if (lapsed || !schedule) return { state: "renew", stash }
  if (!record.broadcast) return { state: "unpublished", stash }
  if (!stash) return { state: "missing_link" }
  return { state: "ready", stash, schedule }
}
