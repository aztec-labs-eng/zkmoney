import type { RegistrationKind, RegistrationSchedule } from "@obsidion/core/types"

export interface AskRules {
  askedTotal(kind: RegistrationKind): bigint
  askOverrideName(kind: RegistrationKind): string
  registrationFloor(schedule: RegistrationSchedule): bigint
}

export interface RegistrationAsk {
  total?: bigint
  floor?: bigint
  spent?: bigint
  seen: bigint
  remaining?: bigint
}

type ClaimTerms = { fee?: string; minDeposit?: string } | null | undefined

export function termsUnpriced(terms: ClaimTerms): boolean {
  if (terms?.fee === undefined || terms.minDeposit === undefined) return false
  return BigInt(terms.fee) === 0n && BigInt(terms.minDeposit) === 0n
}

export function signedSchedule(terms: ClaimTerms): RegistrationSchedule | undefined {
  if (terms?.fee === undefined || terms.minDeposit === undefined) return undefined
  if (termsUnpriced(terms)) return undefined
  return { min: BigInt(terms.minDeposit), fee: BigInt(terms.fee) }
}

export function scheduleForRecord(
  terms: ClaimTerms,
  chainAmounts: RegistrationSchedule | undefined,
  committedFee: bigint | undefined,
): RegistrationSchedule | undefined {
  const names = (schedule: RegistrationSchedule | undefined) =>
    schedule !== undefined && (committedFee === undefined || schedule.fee === committedFee)
      ? schedule
      : undefined
  return names(signedSchedule(terms)) ?? names(chainAmounts)
}

export function signedWithoutSchedule(
  terms: { deadline?: number; fee?: string; minDeposit?: string } | null | undefined,
): boolean {
  if (!terms?.deadline) return false
  return signedSchedule(terms) === undefined
}

export function registrationKind(earned: boolean | undefined): RegistrationKind {
  return earned === true ? "earned_tag" : "standard"
}

export function floorExceedsAsk(
  rules: AskRules,
  schedule: RegistrationSchedule,
  kind: RegistrationKind,
): boolean {
  return rules.registrationFloor(schedule) > rules.askedTotal(kind)
}

export function quotedRegistrationKind(
  rules: AskRules,
  feeWaived: boolean | undefined,
  schedule: RegistrationSchedule | undefined,
): RegistrationKind {
  if (feeWaived !== true) return "standard"
  if (schedule === undefined) return "earned_tag"
  return floorExceedsAsk(rules, schedule, "earned_tag") ? "standard" : "earned_tag"
}

export interface RegistrationQuote {
  total: bigint
  fee?: bigint
  floor?: bigint
}

export function reportShortAsk(rules: AskRules, schedule: RegistrationSchedule): void {
  const floor = rules.registrationFloor(schedule)
  const total = rules.askedTotal("standard")
  if (floor > total)
    console.error(
      `the standard registration deposit this build asks for (${total}) does not cover this ` +
        `deployment's floor (${floor}); raise ${rules.askOverrideName("standard")}`,
    )
}

export function registrationQuote(
  rules: AskRules,
  schedule: RegistrationSchedule | undefined,
  kind: RegistrationKind = "standard",
): RegistrationQuote {
  const total = rules.askedTotal(kind)
  if (schedule === undefined) return { total }
  const floor = rules.registrationFloor(schedule)
  if (floor > total) return { total: floor, fee: schedule.fee, floor }
  return { total, fee: schedule.fee, floor }
}

export type RegistrationOffer =
  | { kind: RegistrationKind; funding: "external_deposit" }
  | {
      kind: "golden_ticket"
      funding: "paylink"
      paylinkId: string
      blocked: boolean
    }

export function registrationOffer(
  terms:
    | {
        fee?: string
        minDeposit?: string
        feeWaived?: boolean
        paylinkFunded?: boolean
        paylinkId?: string
        paylinkBlocked?: boolean
      }
    | null
    | undefined,
): RegistrationOffer {
  if (terms?.paylinkFunded === true && terms.paylinkId) {
    return {
      kind: "golden_ticket",
      funding: "paylink",
      paylinkId: terms.paylinkId,
      blocked: terms.paylinkBlocked === true,
    }
  }
  const waived = !termsUnpriced(terms) && terms?.feeWaived === true
  return { kind: registrationKind(waived), funding: "external_deposit" }
}

export function wireTermsFundLink(
  terms: { fee?: string; minDeposit?: string } | null | undefined,
): boolean {
  if (terms?.fee === undefined) return false
  return !termsUnpriced(terms) && BigInt(terms.fee) > 0n
}

export function wireTermsFundTicket(
  terms:
    | { fee?: string; minDeposit?: string; reduced?: boolean; ticket?: boolean }
    | null
    | undefined,
): boolean {
  return terms?.ticket === true && wireTermsFundLink(terms)
}

export function ticketTagCharge(
  schedule: RegistrationSchedule,
  sweepFee: bigint | undefined,
): bigint | undefined {
  if (sweepFee === undefined) return undefined
  return schedule.fee > sweepFee ? schedule.fee - sweepFee : 0n
}
