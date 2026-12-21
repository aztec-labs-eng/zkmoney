/** How a bridge-in's status reads in its sheet and its Activity row. */
import { displayTokenSymbol } from "@obsidion/core/constants"
import type { BridgeInRecord } from "@obsidion/front-core/headless"
import { assetFigure, countsInOwnUnits } from "../format"

type Status = Pick<BridgeInRecord, "status" | "pays">

/** Where the status sheet's ring stands. */
export type BridgeInPhase = "bridging" | "arriving" | "arrived" | "failed"

/** A payment the bridge filled: the payee's wallet does the rest, so it is paid. */
export const bridgeInPaid = (record: Status): boolean => !!record.pays && record.status === "filled"

/**
 * The status sheet's phase. `landed`: this wallet claimed the deposit's sweeps. A payment lands at
 * the payee's address, so its filled block is its last.
 */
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

/** The coin a bridge-in lands as, with wrapped ether read as ETH. */
export function bridgeInLandingSymbol(record: Pick<BridgeInRecord, "outputSymbol">): string {
  const shown = displayTokenSymbol(record.outputSymbol)
  return shown === "WETH" ? "ETH" : shown
}

/**
 * Whether a bridge-in that fills as `outputToken` lands in Investments: one of `investTokens`, the
 * investing assets' L1 tokens, is that token.
 */
export function bridgeLandsInvested(
  outputToken: string | undefined,
  investTokens: Iterable<string> | undefined,
): boolean {
  if (!outputToken || !investTokens) return false
  const token = outputToken.toLowerCase()
  return [...investTokens].some((t) => t.toLowerCase() === token)
}

/**
 * Whether a bridge-in lands in Investments: its fill's token is one of `investTokens`, every
 * investing asset's L1 token in the deployment. A payment lands at its payee's address, and a
 * record kept before its token was lands in Wallet. Undefined while `investTokens` is unread, and
 * null once its read failed: nothing can say.
 */
export function bridgeInInvested(
  record: Pick<BridgeInRecord, "outputToken" | "pays">,
  investTokens: Iterable<string> | null | undefined,
): boolean | null | undefined {
  if (record.pays || !record.outputToken) return false
  return investTokens && bridgeLandsInvested(record.outputToken, investTokens)
}

/**
 * What a bridge-in lands, floored in its coin's own units where it counts in them, such as ETH, as
 * the asset page shows it. Undefined for a dollar coin, which each view figures its own way.
 */
export function bridgeInCoinFigure(
  record: Pick<BridgeInRecord, "outputAmount" | "outputDecimals" | "outputSymbol">,
): string | undefined {
  const symbol = bridgeInLandingSymbol(record)
  return countsInOwnUnits(symbol)
    ? assetFigure(BigInt(record.outputAmount), record.outputDecimals, symbol)
    : undefined
}
