import {
  depositAmounts,
  isNativeEth,
  type BridgeInRecord,
  type SipaDeposit,
} from "@obsidion/front-core/headless"
import { countsInOwnUnits } from "../../format"
import { bridgeInLandingSymbol } from "../../deposit/bridgeInView"

export type ArrivingNet = bigint | "unknown"

type DepositFields = Pick<
  SipaDeposit,
  "amountAtomic" | "netAmount" | "fee" | "rowToken" | "tokenAddress" | "tokenDecimals"
>

const less = (gross: bigint, fee: bigint): bigint => (gross > fee ? gross - fee : 0n)

export function depositNet(record: DepositFields): ArrivingNet | undefined {
  if (record.netAmount != null || record.fee != null)
    return depositAmounts(record, record.tokenDecimals).netAtomic
  if (BigInt(record.amountAtomic) === 0n || !record.tokenAddress) return undefined
  return !record.rowToken || isNativeEth(record.tokenAddress) ? "unknown" : undefined
}

export function bridgeInNet(
  record: Pick<
    BridgeInRecord,
    "outputToken" | "outputSymbol" | "outputAmount" | "pays" | "status" | "sweepFee"
  >,
  deposit: DepositFields | undefined,
): ArrivingNet | undefined {
  if (!countsInOwnUnits(bridgeInLandingSymbol(record))) return undefined
  const quoted = record.sweepFee === undefined ? undefined : BigInt(record.sweepFee)
  if (deposit && BigInt(deposit.amountAtomic) > 0n) {
    const net = depositNet(deposit)
    return net === "unknown" && quoted !== undefined
      ? less(BigInt(deposit.amountAtomic), quoted)
      : net
  }
  if (record.pays || (record.status !== "pending" && record.status !== "filled")) return undefined
  if (quoted !== undefined) return less(BigInt(record.outputAmount), quoted)
  return "unknown"
}
