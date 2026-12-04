/**
 * The registration deposit's pending row in the activity feed: how it prices the registration, and
 * the figure, detail amounts and pay ask the row shows once front-core's `registrationDepositRow`
 * has read the address. The front words the detail's token amounts.
 */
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

/** How the row prices its registration, before it reads what the address holds. */
export interface RegistrationDepositPricing {
  /** Nothing prices this record and no read is outstanding. */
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
    /** The account service signed a claim that carried no usable schedule. */
    unsignedFallback: boolean
    /** The deployment's schedule: undefined while it is read, null where none can be. */
    chainAmounts: RegistrationSchedule | null | undefined
  },
): RegistrationDepositPricing {
  const committedFee = record.fee !== undefined ? BigInt(record.fee) : undefined
  const amounts = unsignedFallback ? chainAmounts ?? undefined : undefined
  // A schedule prices this record only while it names the fee the address committed to. Committed
  // fee on the record wins; the schedule is only for pre-intent records. A waived tag still owes
  // that fee (the relayer's cut).
  const schedule = scheduleForRecord(terms, amounts, committedFee)
  // Nothing prices this record and no read is outstanding, so no placeholder will be replaced. The
  // row names what was deposited instead.
  const scheduleUnavailable =
    schedule === undefined && !(unsignedFallback && chainAmounts === undefined)
  const feeOwed = committedFee ?? schedule?.fee
  // The floor decides whether the deposit is taken; the asked total is what a row still waiting for
  // one quotes.
  const kind = quotedRegistrationKind(rules, terms?.feeWaived, schedule)
  return { scheduleUnavailable, feeOwed, kind, quote: registrationQuote(rules, schedule, kind) }
}

/** A token amount the row's detail names. */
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
  /** The feed's placeholder for a figure still being read. */
  detecting: string,
) {
  const { gross, credit, short } = row
  const { scheduleUnavailable, feeOwed } = pricing
  const decimals = tokenDecimalsForNetwork(network)
  // A short deposit credits nothing, so the row names what was deposited, unsigned, the way the
  // rail's own rows name a deposit no sweep will move. An unpriceable one names it the same way.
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
    /** The row's figure. */
    amount: label ?? (scheduleUnavailable ? "" : detecting),
    /** The figure the detail heads with: unset while it is read. */
    label,
    deposited,
    fee,
  }
}
