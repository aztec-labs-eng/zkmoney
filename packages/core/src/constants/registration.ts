import type { RegistrationKind, RegistrationSchedule } from "../types/registration.js"

export const REGISTRATION_ASK_DEPOSIT_TOTAL: Record<RegistrationKind, bigint> = {
  standard: 5n * 10n ** 18n,
  earned_tag: 1n * 10n ** 18n,
}

export const REGISTRATION_SCHEDULE_DEFAULTS: Record<RegistrationKind, RegistrationSchedule> = {
  standard: { fee: 425n * 10n ** 16n, min: 15n * 10n ** 16n },
  earned_tag: { fee: 5n * 10n ** 17n, min: 15n * 10n ** 16n },
}

export const REGISTRATION_SIGNED_FEES: readonly bigint[] = [
  0n,
  5n * 10n ** 17n,
  425n * 10n ** 16n,
  49n * 10n ** 17n,
  5n * 10n ** 18n,
  55n * 10n ** 17n,
  10n * 10n ** 18n,
]

export function registrationFloor(schedule: RegistrationSchedule): bigint {
  return schedule.fee + (schedule.min > 1n ? schedule.min : 1n)
}

export const SIPA_SWAP_MAX_SLIPPAGE_BPS = 100n

export interface GoldenTicketDeductions {
  withdrawalFee: bigint
  relayerTip: bigint
  proverTip: bigint
  bridgeRemainder: bigint
}

export interface GoldenTicketQuote {
  sipaTarget: bigint
  burn: bigint
  returned: bigint
}

export function goldenTicketQuote(
  schedule: RegistrationSchedule,
  deductions: GoldenTicketDeductions,
): GoldenTicketQuote {
  const floor = registrationFloor(schedule)
  const withRemainder = schedule.fee + deductions.bridgeRemainder
  const sipaTarget = floor > withRemainder ? floor : withRemainder
  return {
    sipaTarget,
    burn: sipaTarget + deductions.withdrawalFee + deductions.relayerTip + deductions.proverTip,
    returned: sipaTarget - schedule.fee,
  }
}

export const isBaseUnits = (value: string | undefined): value is string =>
  value !== undefined && /^\d+$/.test(value)
