import { PendingRegistrationStore, type PendingRegistrationRecord } from "@obsidion/front-core"
import {
  loadRegistrationTerms,
  signedRegistrationAmounts,
  signedTermsFundableByPaylink,
  type RegistrationAmounts,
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
      amounts: RegistrationAmounts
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
  if (!terms?.paylinkFunded || terms.paylinkId !== linkIdentity(fragment)) return null
  if (terms.paylinkBlocked) return { stash, record, blocked: true }
  if (!signedTermsFundableByPaylink(terms)) return null
  const amounts = signedRegistrationAmounts(terms)
  return amounts ? { stash, record, blocked: false, amounts } : null
}
