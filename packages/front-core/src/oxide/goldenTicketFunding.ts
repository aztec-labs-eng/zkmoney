import {
  GOLDEN_TICKET_BRIDGE_REMAINDER,
  goldenTicketQuote,
  WITHDRAW_RELAYER_TIP,
  type GoldenTicketQuote,
} from "@obsidion/core/constants"
import type { RegistrationSchedule } from "@obsidion/core/types"

export function goldenTicketBurn(
  schedule: RegistrationSchedule,
  proverTip: bigint,
  withdrawalFee: bigint,
): GoldenTicketQuote {
  return goldenTicketQuote(schedule, {
    withdrawalFee,
    relayerTip: WITHDRAW_RELAYER_TIP,
    proverTip,
    bridgeRemainder: GOLDEN_TICKET_BRIDGE_REMAINDER,
  })
}

export interface GoldenTicketCoverage extends GoldenTicketQuote {
  noteAmount: bigint
  immediate: bigint
  eventual: bigint
  covers: boolean
}

export function goldenTicketCoverage(
  noteAmount: bigint,
  schedule: RegistrationSchedule,
  proverTip: bigint,
  withdrawalFee: bigint,
): GoldenTicketCoverage {
  const quote = goldenTicketBurn(schedule, proverTip, withdrawalFee)
  const immediate = noteAmount - quote.burn
  return {
    ...quote,
    noteAmount,
    immediate,
    eventual: immediate + quote.returned,
    covers: noteAmount > quote.burn,
  }
}
