/** How a bridge-in's status reads in its sheet and its Activity row. */
import { displayTokenSymbol } from "@obsidion/core/constants"
import type { BridgeInRecord } from "@obsidion/front-core/headless"
import { coinFigure, countsInOwnUnits } from "../format"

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
 * Whether a bridge-in lands in Investments: its coin counts in its own units, as ETH does, and no
 * Wallet coin is one.
 */
export function bridgeInInvested(record: Pick<BridgeInRecord, "outputSymbol">): boolean {
  return countsInOwnUnits(bridgeInLandingSymbol(record))
}

/**
 * What a bridge-in lands, in its coin's own units where it lands in Investments. Undefined for a
 * dollar coin, which each view figures its own way.
 */
export function bridgeInCoinFigure(
  record: Pick<BridgeInRecord, "outputAmount" | "outputDecimals" | "outputSymbol">,
): string | undefined {
  return bridgeInInvested(record)
    ? coinFigure(BigInt(record.outputAmount), record.outputDecimals, bridgeInLandingSymbol(record))
    : undefined
}
