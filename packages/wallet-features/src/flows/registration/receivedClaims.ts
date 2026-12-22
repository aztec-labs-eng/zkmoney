import { bestEffort } from "@obsidion/core/errors"
import type { NameClaimResponse } from "@obsidion/core/types"
import {
  claimTerms,
  updateRegistrationTerms,
  type PendingRegistrationRecord,
  type TermsWriter,
} from "@obsidion/front-core/headless"
import {
  registrationOffer,
  reportShortAsk,
  signedSchedule,
  wireTermsFundLink,
  wireTermsFundTicket,
  type AskRules,
} from "../../registration/registrationAsk"

export function receivedClaimTerms(
  rules: AskRules,
  claim: Pick<NameClaimResponse, "hold" | "terms">,
) {
  const terms = claimTerms(claim)
  const signed = signedSchedule(terms)
  if (signed) reportShortAsk(rules, signed)
  return terms
}

export function rememberReissuedClaim(
  rules: AskRules,
  registrations: TermsWriter,
  record: Pick<PendingRegistrationRecord, "sipaAddress" | "fee" | "terms">,
  claim: Pick<NameClaimResponse, "hold" | "terms">,
): { ticketRefused: boolean; saved: Promise<unknown> } {
  const stored = record.terms
  const funded = registrationOffer(stored).funding === "paylink"
  const fundable = stored?.paylinkDeposit
    ? wireTermsFundLink(claim.terms)
    : wireTermsFundTicket(claim.terms)
  if (claim.terms && BigInt(claim.terms.fee) !== BigInt(record.fee)) {
    const saved =
      funded && stored && !stored.paylinkBlocked
        ? bestEffort(
            "unknown",
            updateRegistrationTerms(registrations, record, { paylinkBlocked: true }),
          )
        : Promise.resolve()
    return { ticketRefused: funded, saved }
  }
  const saved = bestEffort(
    "unknown",
    updateRegistrationTerms(registrations, record, {
      ...receivedClaimTerms(rules, claim),
      ...(funded && claim.terms ? { paylinkBlocked: !fundable } : {}),
    }),
  )
  return { ticketRefused: funded && claim.terms !== undefined && !fundable, saved }
}
