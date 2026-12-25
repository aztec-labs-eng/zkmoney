import { stablecoinPayoutDecimals } from "@obsidion/sdk"
import { formatUnits, parseUnits } from "viem"
import type { WithdrawalRecord } from "./types"
import {
  withdrawalMessageFacts,
  withdrawalMessages,
  type WithdrawalMessageFields,
} from "../../../engine/withdrawals/withdrawalMessage"

/**
 * Gross / fee / net for an L2→L1 withdrawal, in exact base units plus display strings.
 *
 * Gross is what the burn removed from the L2 balance and what the row shows; net is what reaches
 * the recipient on L1. The fee is everything the recipient does not receive: the prover tip where
 * the burn offered one, the executor's fee, and the relayer tip the executor pays out of the rest.
 *
 * Encoding is per-field: `amount` is a human-decimal string, `rawAmount`, `relayerTip`,
 * `withdrawalFee` and `proverTip` are raw base-unit strings, all in units of `tokenDecimals`.
 */
export interface WithdrawalAmounts {
  grossAtomic: bigint
  /** Relayer tip, 0 where the record does not carry one. */
  tipAtomic: bigint
  /** Prover tip, 0 where the burn offered none. */
  proverTipAtomic: bigint
  /** The executor's fee, 0 where the record carries none. */
  withdrawalFeeAtomic: bigint
  /** The tips and the fee — the whole deduction. */
  feeAtomic: bigint
  netAtomic: bigint
  /** False on records written without a relayer tip — hide the breakdown. */
  feeKnown: boolean
  grossDisplay: string
  feeDisplay: string
  netDisplay: string
}

type WithdrawalAmountFields = Pick<
  WithdrawalRecord,
  "amount" | "rawAmount" | "relayerTip" | "proverTip" | "withdrawalFee" | "tokenDecimals"
>

export function withdrawalAmounts(record: WithdrawalAmountFields): WithdrawalAmounts {
  const feeKnown = record.relayerTip != null
  const tipAtomic = feeKnown ? BigInt(record.relayerTip as string) : 0n
  const proverTipAtomic = feeKnown && record.proverTip != null ? BigInt(record.proverTip) : 0n
  const withdrawalFeeAtomic =
    feeKnown && record.withdrawalFee != null ? BigInt(record.withdrawalFee) : 0n

  const grossAtomic =
    record.rawAmount != null
      ? BigInt(record.rawAmount)
      : parseAmount(record.amount, record.tokenDecimals)

  // The portal takes the prover tip; the executor takes its fee and pays the relayer tip out of the rest.
  const feeAtomic = proverTipAtomic + withdrawalFeeAtomic + tipAtomic
  const diff = grossAtomic - feeAtomic
  const netAtomic = diff > 0n ? diff : 0n

  return {
    grossAtomic,
    tipAtomic,
    proverTipAtomic,
    withdrawalFeeAtomic,
    feeAtomic,
    netAtomic,
    feeKnown,
    grossDisplay: formatUnits(grossAtomic, record.tokenDecimals),
    feeDisplay: formatUnits(feeAtomic, record.tokenDecimals),
    netDisplay: formatUnits(netAtomic, record.tokenDecimals),
  }
}

/** What reached the recipient, in base units of the token paid out. */
export interface WithdrawalReceived {
  atomic: bigint
  decimals: number
}

type PaidWithdrawal = WithdrawalMessageFields &
  Pick<WithdrawalRecord, "stablecoinPayout" | "tokenDecimals">

/**
 * What L1 paid the record's recipient: the payouts of all its messages. Undefined unless a release's
 * receipt shows each one paid, so a planned amount, a recovered one, or one an older build summed
 * never counts as received. An escrow's withdrawal reaches its recipient in its leg, not here.
 */
export function withdrawalReceived(record: PaidWithdrawal): WithdrawalReceived | undefined {
  const paid = withdrawalMessages(record).flatMap(({ outcome }) =>
    outcome?.kind === "paid" ? BigInt(outcome.payout) : [],
  )
  if (paid.length !== withdrawalMessages(record).length) return undefined
  return { atomic: paid.reduce((sum, amount) => sum + amount, 0n), decimals: paidDecimals(record) }
}

const paidDecimals = ({ stablecoinPayout, tokenDecimals }: PaidWithdrawal) =>
  stablecoinPayout ? stablecoinPayoutDecimals(stablecoinPayout.output) : tokenDecimals

/**
 * The amount received that a finished withdrawal's screens and its CSV row name:
 * {@link withdrawalReceived}'s, else, for a burn of one, the sum an older build stored with no proof
 * of whom it paid. Undefined in every other phase, so a recovery's payout is never one.
 */
export function receivedFigure(
  record: PaidWithdrawal & Pick<WithdrawalRecord, "phase">,
): WithdrawalReceived | undefined {
  if (record.phase !== "done") return undefined
  const [message, ...others] = withdrawalMessages(record)
  const outcome = message?.outcome
  if (!others.length && outcome?.kind === "unknown" && outcome.payout !== undefined)
    return { atomic: BigInt(outcome.payout), decimals: paidDecimals(record) }
  return withdrawalReceived(record)
}

/** Swap-on-withdraw view of a record: the DAI deductions ahead of the swap, the escrow's swap
 *  input, and the submit-time output estimate where recorded. The direct deductions come through
 *  {@link withdrawalAmounts}. */
export interface SwapWithdrawalAmounts {
  grossAtomic: bigint
  /** All DAI deductions ahead of the swap. */
  feeAtomic: bigint
  /** False until every deduction is on the record — hide the fee/estimate breakdown before that. */
  feeKnown: boolean
  /** `gross - fee - gas`, clamped at zero — the escrow's input to its route. */
  swapInputAtomic: bigint
  /** The DAI the escrow swaps to ETH for gas, and the ETH quoted for it. Absent without a gas swap. */
  gas?: { daiAtomic: bigint; daiDisplay: string; ethOutDisplay?: string }
  grossDisplay: string
  feeDisplay: string
  /** Absent when the record carries no quote, the fee is unknown, or nothing is left to swap. */
  estimate?: {
    outAtomic: bigint
    outDecimals: number
    outDisplay: string
    /** Output units per 1 DAI: the quote over the swap input. */
    rate: number
  }
}

type SwapWithdrawalAmountFields = WithdrawalAmountFields &
  WithdrawalMessageFields &
  Pick<
    WithdrawalRecord,
    | "stablecoinPayout"
    | "swapOutput"
    | "swapRelayerTip"
    | "swapEstimatedOut"
    | "swapOutputDecimals"
    | "swapDaiForGas"
    | "swapEstimatedGasOut"
    | "bridgeOut"
  >

/** Across's input tokens on Ethereum, USDC and USDT, have 6 decimals. */
export const ACROSS_INPUT_DECIMALS = 6

/** What the recipient gets when a swap runs: a swap escrow's or a swapped payout's output. */
export function withdrawalOutput(
  record: Pick<WithdrawalRecord, "swapOutput" | "stablecoinPayout">,
): WithdrawalRecord["swapOutput"] {
  return record.swapOutput ?? record.stablecoinPayout?.output
}

/**
 * Undefined for a direct withdrawal — `withdrawalAmounts` is the whole story there. A swapped payout has no escrow: its
 * swap input is what the executor routes, and its output what arrived, else its quote. A gas share the executor skipped
 * stayed in the route.
 */
export function swapWithdrawalAmounts(
  record: SwapWithdrawalAmountFields,
): SwapWithdrawalAmounts | undefined {
  const payout = record.stablecoinPayout
  if (record.swapOutput == null && !payout) return undefined
  const { grossAtomic, feeAtomic: directFeeAtomic } = withdrawalAmounts(record)

  // A bridge-out keeps its escrow tip and Across's cut on `bridgeOut`.
  const { bridgeOut } = record
  const relayerTip = record.swapRelayerTip ?? bridgeOut?.relayerTip
  const acrossFee = bridgeOut
    ? BigInt(bridgeOut.acrossFee) * 10n ** BigInt(record.tokenDecimals - ACROSS_INPUT_DECIMALS)
    : 0n
  const feeAtomic = directFeeAtomic + (relayerTip != null ? BigInt(relayerTip) : 0n) + acrossFee
  const feeKnown = record.relayerTip != null
  const payoutGas =
    payout?.daiForGas != null && payout.gasDelivered !== "0" ? BigInt(payout.daiForGas) : 0n
  const gasAtomic = record.swapDaiForGas != null ? BigInt(record.swapDaiForGas) : payoutGas
  const gasOut = record.swapEstimatedGasOut ?? payout?.gasDelivered ?? payout?.estimatedGasOut
  const diff = grossAtomic - feeAtomic - gasAtomic
  const swapInputAtomic = diff > 0n ? diff : 0n
  const gas =
    gasAtomic > 0n
      ? {
          daiAtomic: gasAtomic,
          daiDisplay: formatUnits(gasAtomic, record.tokenDecimals),
          ...(gasOut != null ? { ethOutDisplay: formatUnits(BigInt(gasOut), 18) } : {}),
        }
      : undefined

  let estimate: SwapWithdrawalAmounts["estimate"]
  // A filled bridge-out's paid amount, else the quote: the swap's estimate or the bridge's floor.
  const estimatedOut = payout
    ? withdrawalMessageFacts(record).receivedAmount ?? payout.estimatedOut
    : bridgeOut?.filledAmount ?? record.swapEstimatedOut ?? bridgeOut?.minReceived
  const outDecimals = payout ? stablecoinPayoutDecimals(payout.output) : record.swapOutputDecimals
  if (feeKnown && swapInputAtomic > 0n && estimatedOut != null && outDecimals != null) {
    const outAtomic = BigInt(estimatedOut)
    const outDisplay = formatUnits(outAtomic, outDecimals)
    estimate = {
      outAtomic,
      outDecimals,
      outDisplay,
      rate: Number(outDisplay) / Number(formatUnits(swapInputAtomic, record.tokenDecimals)),
    }
  }

  return {
    grossAtomic,
    feeAtomic,
    feeKnown,
    swapInputAtomic,
    ...(gas ? { gas } : {}),
    grossDisplay: formatUnits(grossAtomic, record.tokenDecimals),
    feeDisplay: formatUnits(feeAtomic, record.tokenDecimals),
    estimate,
  }
}

// A corrupt/legacy `amount` must not crash the detail sheet — mirror the degrade-to-zero posture
// of the deposit amounts helper.
function parseAmount(amount: string, decimals: number): bigint {
  try {
    return parseUnits(amount, decimals)
  } catch {
    return 0n
  }
}
