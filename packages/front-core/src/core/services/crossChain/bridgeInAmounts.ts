import type { BridgeInRecord } from "./types"

export interface BridgeInReturned {
  symbol: string
  amount: bigint
  decimals: number
  other: boolean
}

export function bridgeInReturned(
  record: Pick<BridgeInRecord, "status" | "symbol" | "inputAmount" | "inputDecimals" | "bridged">,
): BridgeInReturned {
  const refund = record.status === "refunded" || record.status === "expired"
  const bridged = refund ? record.bridged : undefined
  return bridged
    ? {
        symbol: bridged.symbol,
        amount: BigInt(bridged.amount),
        decimals: bridged.decimals,
        other: true,
      }
    : {
        symbol: record.symbol,
        amount: BigInt(record.inputAmount),
        decimals: record.inputDecimals,
        other: false,
      }
}
