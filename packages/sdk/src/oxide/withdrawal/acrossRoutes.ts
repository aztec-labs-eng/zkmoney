import {
  ACROSS_EVM_DESTINATIONS,
  acrossEvmDestination,
  type AcrossBridgeRoute,
} from "@obsidion/app-client/bridge_out/across_bridge.js"
import type { RelayerTipEstimate } from "../tip/l1OperationQuote.js"

export type { AcrossBridgeRoute } from "@obsidion/app-client/bridge_out/across_bridge.js"
export { fetchAcrossDepositStatus } from "@obsidion/app-client/bridge_out/across_api.js"

/** What Across can land on another chain from a withdrawal: the release converts DAI into one of these. */
export type BridgeOutToken = keyof typeof ACROSS_EVM_DESTINATIONS

/** Whether a withdrawal can land `symbol` on another chain at all. */
export const isBridgeOutToken = (symbol: string): symbol is BridgeOutToken =>
  Object.hasOwn(ACROSS_EVM_DESTINATIONS, symbol)

/** The Across route for `token` to `chainId`; undefined where Across has none. */
export function acrossBridgeRoute(
  token: BridgeOutToken,
  chainId: number,
): AcrossBridgeRoute | undefined {
  const table = ACROSS_EVM_DESTINATIONS[token] as Record<string, { chainId: bigint }>
  const chain = Object.keys(table).find((key) => table[key]!.chainId === BigInt(chainId))
  return chain ? acrossEvmDestination(token, chain as never) : undefined
}

/** A bridge-out's price: what Across keeps and lands, and the release's tip. */
export interface BridgeOutQuote {
  /** Across input-token units the route keeps back for Across. */
  acrossFee: bigint
  /** Output-token units the recipient receives at the conversion's floor. */
  minReceived: bigint
  /** Across input-token units under which Across refuses the deposit. */
  minDeposit: bigint
  tip: RelayerTipEstimate
}
