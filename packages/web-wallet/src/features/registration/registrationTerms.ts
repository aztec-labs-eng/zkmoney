import { bestEffort } from "@obsidion/core/errors"
import { Network } from "@obsidion/core/constants"
import type { NameClaimResponse } from "@obsidion/core/types"
import {
  claimRecord,
  claimTerms,
  updateRegistrationTerms,
  type PendingRegistrationRecord,
  type RegistrationTerms,
  type TermsWriter,
} from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import type { WebWalletConfig } from "../../config/env"
import { useSession } from "../../session/session"
import errorWords from "../../errors/catalog.copy"

export { askedTotal } from "./askRules"
export {
  floorExceedsAsk,
  quotedRegistrationKind,
  registrationKind,
  registrationOffer,
  registrationQuote,
  scheduleForRecord,
  signedSchedule,
  signedWithoutSchedule,
  termsUnpriced,
  ticketTagCharge,
  wireTermsFundLink,
  wireTermsFundTicket,
  type RegistrationOffer,
  type RegistrationQuote,
} from "@obsidion/wallet-features/registration/registrationAsk"
import { askRules } from "./askRules"
import {
  registrationOffer,
  reportShortAsk,
  signedSchedule,
  wireTermsFundLink,
  wireTermsFundTicket,
} from "@obsidion/wallet-features/registration/registrationAsk"

/** Why a ticket signup cannot go on: its renewed quote is not one the link can pay. */
export const PAYLINK_TICKET_REFUSED_MESSAGE = errorWords["registration.ticketRefused"]

/** A ticket signup that goes on without its ticket: the network paused them before it was redeemed. */
export const PAYLINK_TICKET_PAUSED_MESSAGE =
  "paylink tickets are paused right now, so the tag is at its usual price. Your payment is claimed once you enter the wallet."

/** The terms a claim writes onto its record; a short signed schedule is reported as it arrives. */
export function receivedClaimTerms(claim: Pick<NameClaimResponse, "hold" | "terms">) {
  const terms = claimTerms(claim)
  const signed = signedSchedule(terms)
  if (signed) reportShortAsk(askRules, signed)
  return terms
}

/**
 * A re-issued claim's deadline and schedule replace the stored terms when it prices the fee the
 * record's address committed to. One priced otherwise cannot register that address, and is left for
 * the caller to refuse. A claim carrying no schedule is no evidence the signed one was wrong, so it
 * refreshes the deadline and leaves the schedule standing.
 *
 * A ticket-funded registration keeps its link either way. Renewed terms the link cannot pay, or
 * that price another fee, block it (`ticketRefused`); terms it can pay lift the block; terms that
 * carry no schedule leave it as it was.
 */
export function rememberReissuedClaim(
  registrations: TermsWriter,
  record: Pick<PendingRegistrationRecord, "sipaAddress" | "fee" | "terms">,
  claim: Pick<NameClaimResponse, "hold" | "terms">,
): { ticketRefused: boolean } {
  const stored = record.terms
  const funded = registrationOffer(stored).funding === "paylink"
  const fundable = stored?.paylinkDeposit
    ? wireTermsFundLink(claim.terms)
    : wireTermsFundTicket(claim.terms)
  if (claim.terms && BigInt(claim.terms.fee) !== BigInt(record.fee)) {
    // Terms priced for another fee cannot register this address, so the stored quote stands; a
    // link-funded registration is blocked on them all the same, since its link cannot pay them.
    if (funded && stored && !stored.paylinkBlocked)
      void bestEffort(
        "unknown",
        updateRegistrationTerms(registrations, record, { paylinkBlocked: true }),
      )
    return { ticketRefused: funded }
  }
  // A claim carrying no schedule refreshes the deadline and leaves the stored schedule standing.
  void bestEffort(
    "unknown",
    updateRegistrationTerms(registrations, record, {
      ...receivedClaimTerms(claim),
      ...(funded && claim.terms ? { paylinkBlocked: !fundable } : {}),
    }),
  )
  return { ticketRefused: funded && claim.terms !== undefined && !fundable }
}

export function useRegistrationTerms(
  account: string | undefined,
  tag?: string,
): RegistrationTerms | null {
  return useStore(
    useSession().registrations.view,
    (view) => claimRecord(view.records, account, tag)?.terms ?? null,
  )
}

/** Where the deposit is sent, for copy: the L1 by name, or the sandbox's local chain. */
export function depositChainLabel(config: WebWalletConfig): string {
  return config.network === Network.SANDBOX ? "the sandbox L1" : config.l1Chain.name
}
