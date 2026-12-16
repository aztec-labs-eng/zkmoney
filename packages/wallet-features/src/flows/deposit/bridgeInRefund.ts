import {
  bridgeInReturned,
  type BridgeInRecord,
  type BridgeInReturned,
} from "@obsidion/front-core/headless"
import { bridgeInLandingSymbol } from "../../deposit/bridgeInView"

/**
 * What a bridge-in that ended short returns, as the wallet names it: wrapped ether a native deposit
 * sent reads as the ETH it was, the coin sent.
 */
export function bridgeInRefund(
  record: Pick<BridgeInRecord, "status" | "symbol" | "inputAmount" | "inputDecimals" | "bridged">,
): BridgeInReturned {
  const back = bridgeInReturned(record)
  if (!back.other || !record.bridged?.wrapped) return back
  const symbol = bridgeInLandingSymbol({ outputSymbol: back.symbol })
  return { ...back, symbol, other: symbol !== record.symbol }
}
