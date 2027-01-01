import { stablecoinPayoutDecimals } from "@obsidion/sdk"
import { formatUnits, parseUnits } from "viem"
import type { WithdrawalRecord } from "./types"

/**
 * Gross / fee / net for an L2→L1 withdrawal, in exact base units plus display strings.
 *
 * Gross is what the burn removed from the L2 balance and what the row shows; net is what reaches
 * the recipient on L1. The fee is everything the recipient does not receive: the executor's fee, a
 * faster withdrawal's price, and the relayer tip where the burn offered one.
 *
 * Encoding is per-field: `amount` is a human-decimal string, `rawAmount`, `relayerTip`,
 * `withdrawalFee` and `proverTip` are raw base-unit strings, all in units of `tokenDecimals`.
 */
export interface WithdrawalAmounts {
  grossAtomic: bigint
  /** A faster withdrawal's price, 0 on a standard burn. */
  proverTipAtomic: bigint
  /** The executor's fee, 0 where the record carries none. */
  withdrawalFeeAtomic: bigint
  /** The tips and the fee — the whole deduction. */
  feeAtomic: bigint
  netAtomic: bigint
  /** False on records written with neither a fee nor a relayer tip — hide the breakdown. */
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
  const feeKnown = record.withdrawalFee != null || record.relayerTip != null
  const tipAtomic = record.relayerTip != null ? BigInt(record.relayerTip) : 0n
  const proverTipAtomic = feeKnown && record.proverTip != null ? BigInt(record.proverTip) : 0n
  const withdrawalFeeAtomic = record.withdrawalFee != null ? BigInt(record.withdrawalFee) : 0n

  const grossAtomic =
    record.rawAmount != null
      ? BigInt(record.rawAmount)
      : parseAmount(record.amount, record.tokenDecimals)

  const feeAtomic = proverTipAtomic + withdrawalFeeAtomic + tipAtomic
  const diff = grossAtomic - feeAtomic
  const netAtomic = diff > 0n ? diff : 0n

  return {
    grossAtomic,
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

/** A swapped withdrawal's view of a record: the DAI deductions ahead of the swap, the swap's
 *  input, and the submit-time output estimate where recorded. The direct deductions come through
 *  {@link withdrawalAmounts}. */
export interface SwapWithdrawalAmounts {
  grossAtomic: bigint
  /** All DAI deductions ahead of the swap. */
  feeAtomic: bigint
  /** False until every deduction is on the record — hide the fee/estimate breakdown before that. */
  feeKnown: boolean
  /** `gross - fee - gas`, clamped at zero — the route's input. */
  swapInputAtomic: bigint
  /** The DAI the release sells for ETH for gas, and the ETH quoted for it. Absent without a gas swap. */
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
  Pick<
    WithdrawalRecord,
    | "stablecoinPayout"
    | "receivedAmount"
    | "swapOutput"
    | "swapRelayerTip"
    | "swapEstimatedOut"
    | "swapOutputDecimals"
    | "bridgeOut"
    | "executorSwap"
  >

/** Whether the burn set a tip aside for whoever sends its release. */
export const offersReleaseTip = (
  record: Pick<WithdrawalRecord, "relayerTip" | "swapRelayerTip" | "bridgeOut">,
): boolean =>
  [record.relayerTip, record.swapRelayerTip, record.bridgeOut?.relayerTip].some(
    (tip) => tip != null && BigInt(tip) > 0n,
  )

/** Across's input tokens on Ethereum, USDC and USDT, have 6 decimals. */
export const ACROSS_INPUT_DECIMALS = 6

/** What the recipient gets when a swap runs. */
export function withdrawalOutput(
  record: Pick<WithdrawalRecord, "swapOutput" | "stablecoinPayout">,
): WithdrawalRecord["swapOutput"] {
  return record.swapOutput ?? record.stablecoinPayout?.output
}

/**
 * Undefined for a direct withdrawal — `withdrawalAmounts` is the whole story there. The swap input is
 * what the executor routes, and the output what arrived, else its quote. A gas share the executor skipped stayed in the
 * route.
 */
export function swapWithdrawalAmounts(
  record: SwapWithdrawalAmountFields,
): SwapWithdrawalAmounts | undefined {
  const payout = record.stablecoinPayout
  if (record.swapOutput == null && !payout) return undefined
  const { grossAtomic, feeAtomic: directFeeAtomic, feeKnown } = withdrawalAmounts(record)

  // A bridge-out keeps Across's cut on `bridgeOut`, and the tip of a release that paid one.
  const { bridgeOut } = record
  const relayerTip = record.swapRelayerTip ?? bridgeOut?.relayerTip
  const acrossFee = bridgeOut
    ? BigInt(bridgeOut.acrossFee) * 10n ** BigInt(record.tokenDecimals - ACROSS_INPUT_DECIMALS)
    : 0n
  const feeAtomic = directFeeAtomic + (relayerTip != null ? BigInt(relayerTip) : 0n) + acrossFee
  const gasAtomic =
    payout?.daiForGas != null && payout.gasDelivered !== "0" ? BigInt(payout.daiForGas) : 0n
  const gasOut = payout?.gasDelivered ?? payout?.estimatedGasOut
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
  // What arrived, else the quote: a filled bridge-out's or an executor swap's paid amount, else the
  // swap's estimate or the bridge's floor.
  const paid = record.executorSwap ? record.receivedAmount : bridgeOut?.filledAmount
  const estimatedOut = payout
    ? record.receivedAmount ?? payout.estimatedOut
    : paid ?? record.swapEstimatedOut ?? bridgeOut?.minReceived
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
