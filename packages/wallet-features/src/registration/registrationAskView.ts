/** The open registration's ask, priced from the facts the session's `registrationAsk` holds. */
import type { RegistrationAskFacts } from "@obsidion/front-core/headless"
import { depositShown, type AdmissionRules } from "./admission"
import {
  quotedRegistrationKind,
  registrationQuote,
  scheduleForRecord,
  signedWithoutSchedule,
  termsUnpriced,
  type RegistrationAsk,
} from "./registrationAsk"

/**
 * Registrations are paused for the open registration: its terms leave the price to a deployment
 * that prices none, so nothing can be asked for.
 */
export function selectRegistrationsPaused(facts: RegistrationAskFacts): boolean {
  return signedWithoutSchedule(facts.terms) && facts.chainSchedule === null
}

/**
 * The ask the registration sheet prices, and what its address already holds. Null without facts,
 * and where the terms leave the price to a deployment that prices no registration.
 */
export function selectRegistrationAsk(
  facts: RegistrationAskFacts | null,
  rules: AdmissionRules,
): RegistrationAsk | null {
  if (!facts) return null
  const { record, terms, chainSchedule, deposit } = facts
  const unsignedFallback = signedWithoutSchedule(terms)
  if (selectRegistrationsPaused(facts)) return null
  const committedFee = record.fee !== undefined ? BigInt(record.fee) : undefined
  const schedule = scheduleForRecord(
    terms,
    unsignedFallback ? chainSchedule ?? undefined : undefined,
    committedFee,
  )
  const feeWaived = !termsUnpriced(terms) && terms?.feeWaived === true
  const { total, floor } = registrationQuote(
    rules,
    schedule,
    quotedRegistrationKind(rules, feeWaived, schedule),
  )
  const seen = depositShown(rules, deposit)
  const remaining = seen > 0n && seen < total ? total - seen : undefined
  return { total, floor, spent: committedFee ?? schedule?.fee, seen, remaining }
}
