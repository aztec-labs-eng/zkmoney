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

export function selectRegistrationsPaused(facts: RegistrationAskFacts): boolean {
  return signedWithoutSchedule(facts.terms) && facts.chainSchedule === null
}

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
