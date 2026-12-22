import {
  WALLET_TOKEN_SYMBOL,
  tokenDecimalsForNetwork,
  type Network,
} from "@obsidion/core/constants"
import type { RegistrationKind, RegistrationSchedule } from "@obsidion/core/types"
import type {
  PendingRegistrationRecord,
  RegistrationDepositRow,
  RegistrationFunding,
  RegistrationTerms,
} from "@obsidion/front-core/headless"
import { usdFigure } from "../format"
import type { AdmissionRules } from "../registration/admission"
import {
  quotedRegistrationKind,
  registrationQuote,
  scheduleForRecord,
  type AskRules,
  type RegistrationQuote,
} from "../registration/registrationAsk"

export interface RegistrationDepositPricing {
  scheduleUnavailable: boolean
  feeOwed: bigint | undefined
  kind: RegistrationKind
  quote: RegistrationQuote
}

export function registrationDepositPricing(
  rules: AskRules,
  {
    record,
    terms,
    unsignedFallback,
    chainAmounts,
  }: {
    record: Pick<PendingRegistrationRecord, "fee">
    terms: RegistrationTerms | null
    unsignedFallback: boolean
    chainAmounts: RegistrationSchedule | null | undefined
  },
): RegistrationDepositPricing {
  const committedFee = record.fee !== undefined ? BigInt(record.fee) : undefined
  const amounts = unsignedFallback ? chainAmounts ?? undefined : undefined
  const schedule = scheduleForRecord(terms, amounts, committedFee)
  const scheduleUnavailable =
    schedule === undefined && !(unsignedFallback && chainAmounts === undefined)
  const feeOwed = committedFee ?? schedule?.fee
  const kind = quotedRegistrationKind(rules, terms?.feeWaived, schedule)
  return { scheduleUnavailable, feeOwed, kind, quote: registrationQuote(rules, schedule, kind) }
}

export interface DepositTokenAmount {
  amount: bigint
  decimals: number
  symbol: string
}

export function registrationDepositEntry(
  rules: Pick<AdmissionRules, "formatUnits">,
  {
    record,
    row,
    pricing,
    network,
    funding,
  }: {
    record: PendingRegistrationRecord
    row: RegistrationDepositRow
    pricing: RegistrationDepositPricing
    network: Network
    funding: RegistrationFunding | null | undefined
  },
  detecting: string,
) {
  const { gross, credit, short } = row
  const { scheduleUnavailable, feeOwed } = pricing
  const decimals = tokenDecimalsForNetwork(network)
  const label = row.returned
    ? ""
    : credit !== undefined
    ? credit > 0n
      ? `+${usdFigure(rules.formatUnits(credit, decimals))}`
      : ""
    : (short || scheduleUnavailable) && gross !== undefined && gross > 0n
    ? usdFigure(rules.formatUnits(gross, decimals))
    : undefined
  const deposited: DepositTokenAmount | undefined = funding
    ? { amount: funding.amount, decimals: funding.token.decimals, symbol: funding.token.symbol }
    : gross !== undefined && gross > 0n
    ? { amount: gross, decimals, symbol: WALLET_TOKEN_SYMBOL }
    : undefined
  const fee: DepositTokenAmount | undefined =
    feeOwed === undefined ? undefined : { amount: feeOwed, decimals, symbol: WALLET_TOKEN_SYMBOL }
  return {
    ts: record.fundedAt ?? record.startTime,
    amount: label ?? (scheduleUnavailable ? "" : detecting),
    label,
    deposited,
    fee,
  }
}
