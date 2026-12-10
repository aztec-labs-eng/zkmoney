/**
 * The figures a ticket signup's split prices: what the link pays to the registration and what the
 * person receives follow from them. `paylinkSignupQuote` prices them with front-core's
 * `ticketSignupFunding` of the same figures.
 */
import type { RegistrationSchedule } from "@obsidion/core/types"
import type { TicketSignupStash } from "@obsidion/front-core/headless"
import type { paylinkSignupQuote } from "./paylinkSignupQuote"

/**
 * The schedule a ticket signup's split prices: the signed one, else the one the service advertised
 * before the ticket was spent. None without a stashed link.
 */
export function ticketSplitSchedule(
  stash: TicketSignupStash | null,
  schedule: RegistrationSchedule | undefined,
): RegistrationSchedule | undefined {
  if (!stash) return undefined
  return schedule ?? { fee: BigInt(stash.schedule.fee), min: BigInt(stash.schedule.minDeposit) }
}

export type TicketSplitFigures = Omit<Parameters<typeof paylinkSignupQuote>[0], "funding">

/**
 * What a ticket signup's split prices, once its tip and withdrawal fee are read. Before the passkey
 * the tip is Standard's until the speed's quote answers: a passkey started then commits Standard.
 * Undefined while a figure is missing.
 */
export function ticketSplitFigures(i: {
  stash: TicketSignupStash | null
  /** `ticketSplitSchedule`'s. */
  schedule?: RegistrationSchedule
  sweepFee?: bigint
  /** The tip the speed choice shows; unset until its quote answers. */
  proverTip?: bigint
  withdrawalFee?: bigint
  beforePasskey: boolean
  /** The tag is free: `ticketTagWaived`'s. */
  waived: boolean
}): TicketSplitFigures | undefined {
  const { stash, schedule, withdrawalFee } = i
  const proverTip = i.proverTip ?? (i.beforePasskey ? 0n : undefined)
  if (!stash || !schedule || proverTip === undefined || withdrawalFee === undefined)
    return undefined
  return {
    ...(stash.amount !== undefined ? { paylink: BigInt(stash.amount) } : {}),
    schedule,
    sweepFee: i.sweepFee,
    proverTip,
    withdrawalFee,
    ticket: i.waived,
  }
}
