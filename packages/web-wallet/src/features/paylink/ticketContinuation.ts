import { PendingRegistrationStore, type PendingRegistrationRecord } from "@obsidion/front-core"
import {
  loadRegistrationTerms,
  signedRegistrationAmounts,
  signedTermsFundableByPaylink,
  type RegistrationAmounts,
} from "../onboarding/registrationTerms"
import { webStorage } from "../../platform/storage/WebStorageAdapter"
import { peekTicketSignup, type TicketSignupStash } from "./claimStash"

export interface TicketSignupContinuation {
  stash: TicketSignupStash
  record: PendingRegistrationRecord
  amounts: RegistrationAmounts
}

/**
 * The ticket-funded signup this account left at its review step: the stashed link is the one that
 * paid for it, and this account's open registration carries the reduced terms the ticket bought
 * and still waits for the claim's burn. Home then claims with that burn, never as a plain claim
 * that would credit the whole note and leave the name unfunded. Any other stashed link, or a
 * marker another account's signup left, is an ordinary claim.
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
  if (!terms?.paylinkFunded || !signedTermsFundableByPaylink(terms)) return null
  const amounts = signedRegistrationAmounts(terms)
  return amounts ? { stash, record, amounts } : null
}
