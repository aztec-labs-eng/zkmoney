import { displayTokenSymbol } from "@obsidion/core/constants"
import type { BridgeInRecord } from "@obsidion/front-core/headless"
import { assetFigure, countsInOwnUnits } from "../format"

type Status = Pick<BridgeInRecord, "status" | "pays">

export type BridgeInPhase = "bridging" | "arriving" | "arrived" | "failed"

export const bridgeInPaid = (record: Status): boolean => !!record.pays && record.status === "filled"

export function bridgeInPhase(record: Status, landed: boolean): BridgeInPhase {
  switch (record.status) {
    case "signing":
    case "pending":
      return "bridging"
    case "filled":
      return landed && !record.pays ? "arrived" : "arriving"
    default:
      return "failed"
  }
}

export function bridgeInLandingSymbol(record: Pick<BridgeInRecord, "outputSymbol">): string {
  const shown = displayTokenSymbol(record.outputSymbol)
  return shown === "WETH" ? "ETH" : shown
}

export function bridgeLandsInvested(
  outputToken: string | undefined,
  investTokens: Iterable<string> | undefined,
): boolean {
  if (!outputToken || !investTokens) return false
  const token = outputToken.toLowerCase()
  return [...investTokens].some((t) => t.toLowerCase() === token)
}

export function bridgeInInvested(
  record: Pick<BridgeInRecord, "outputToken" | "pays">,
  investTokens: Iterable<string> | null | undefined,
): boolean | null | undefined {
  if (record.pays || !record.outputToken) return false
  return investTokens && bridgeLandsInvested(record.outputToken, investTokens)
}

export function bridgeInCoinFigure(
  record: Pick<BridgeInRecord, "outputAmount" | "outputDecimals" | "outputSymbol">,
): string | undefined {
  const symbol = bridgeInLandingSymbol(record)
  return countsInOwnUnits(symbol)
    ? assetFigure(BigInt(record.outputAmount), record.outputDecimals, symbol)
    : undefined
}
