import { stablecoinPayoutDecimals } from "@obsidion/sdk"
import { formatUnits, parseUnits } from "viem"
import type { WithdrawalRecord } from "./types"

export interface WithdrawalAmounts {
  grossAtomic: bigint
  tipAtomic: bigint
  proverTipAtomic: bigint
  withdrawalFeeAtomic: bigint
  feeAtomic: bigint
  netAtomic: bigint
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

export interface SwapWithdrawalAmounts {
  grossAtomic: bigint
  feeAtomic: bigint
  feeKnown: boolean
  swapInputAtomic: bigint
  gas?: { daiAtomic: bigint; daiDisplay: string; ethOutDisplay?: string }
  grossDisplay: string
  feeDisplay: string
  estimate?: {
    outAtomic: bigint
    outDecimals: number
    outDisplay: string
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
    | "swapDaiForGas"
    | "swapEstimatedGasOut"
    | "bridgeOut"
    | "executorSwap"
  >

export const ACROSS_INPUT_DECIMALS = 6

export function withdrawalOutput(
  record: Pick<WithdrawalRecord, "swapOutput" | "stablecoinPayout">,
): WithdrawalRecord["swapOutput"] {
  return record.swapOutput ?? record.stablecoinPayout?.output
}

export function swapWithdrawalAmounts(
  record: SwapWithdrawalAmountFields,
): SwapWithdrawalAmounts | undefined {
  const payout = record.stablecoinPayout
  if (record.swapOutput == null && !payout) return undefined
  const { grossAtomic, feeAtomic: directFeeAtomic } = withdrawalAmounts(record)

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

function parseAmount(amount: string, decimals: number): bigint {
  try {
    return parseUnits(amount, decimals)
  } catch {
    return 0n
  }
}
