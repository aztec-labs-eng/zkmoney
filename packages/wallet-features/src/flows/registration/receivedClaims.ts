/** What a claim from the account service writes onto its registration record. */
import { bestEffort } from "@obsidion/core/errors"
import type { NameClaimResponse } from "@obsidion/core/types"
import {
  claimTerms,
  updateRegistrationTerms,
  type OxideSignDeps,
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

/** The terms a claim writes onto its record; a short signed schedule is reported as it arrives. */
export function receivedClaimTerms(
  rules: AskRules,
  claim: Pick<NameClaimResponse, "hold" | "terms">,
) {
  const terms = claimTerms(claim)
  const signed = signedSchedule(terms)
  if (signed) reportShortAsk(rules, signed)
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
 *
 * `saved` settles once the terms write does.
 */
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
    // Terms priced for another fee cannot register this address, so the stored quote stands; a
    // link-funded registration is blocked on them all the same, since its link cannot pay them.
    const saved =
      funded && stored && !stored.paylinkBlocked
        ? bestEffort(
            "unknown",
            updateRegistrationTerms(registrations, record, { paylinkBlocked: true }),
          )
        : Promise.resolve()
    return { ticketRefused: funded, saved }
  }
  // A claim carrying no schedule refreshes the deadline and leaves the stored schedule standing.
  const saved = bestEffort(
    "unknown",
    updateRegistrationTerms(registrations, record, {
      ...receivedClaimTerms(rules, claim),
      ...(funded && claim.terms ? { paylinkBlocked: !fundable } : {}),
    }),
  )
  return { ticketRefused: funded && claim.terms !== undefined && !fundable, saved }
}

/** `signDeps`, with each claim they re-issue for `record` saved on it. `onSaved` hears each outcome. */
export function savingReissuedClaims(
  rules: AskRules,
  registrations: TermsWriter,
  record: Pick<PendingRegistrationRecord, "sipaAddress" | "fee" | "terms">,
  signDeps: OxideSignDeps,
  onSaved?: (outcome: ReturnType<typeof rememberReissuedClaim>) => void,
): OxideSignDeps {
  const { accountService } = signDeps
  return {
    ...signDeps,
    accountService: {
      signDomain: async (...args: Parameters<typeof accountService.signDomain>) => {
        const claim = await accountService.signDomain(...args)
        const outcome = rememberReissuedClaim(rules, registrations, record, claim)
        onSaved?.(outcome)
        return claim
      },
    },
  }
}
