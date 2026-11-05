import { AcrossBridgeIn } from "./acrossBridgeIn"
import { FakeBridgeIn, type FakeFill } from "./fakeBridgeIn"
import type { BridgeInProvider } from "./types"

export { AcrossBridgeIn, acrossBelowFee } from "./acrossBridgeIn"
export { FakeBridgeIn } from "./fakeBridgeIn"
export type { FakeFill } from "./fakeBridgeIn"
export { BRIDGE_IN_TERMINAL } from "./types"
export { acrossFillIn, FILLED_RELAY } from "./acrossFill"
export type { AcrossFill, ReceiptLog } from "./acrossFill"
export type {
  BridgeInDeposit,
  BridgeInDepositLookup,
  BridgeInProvider,
  BridgeInQuote,
  BridgeInQuoteRequest,
  BridgeInRecord,
  BridgeInStatus,
  BridgeTx,
} from "./types"

/** The provider's side of a profile's bridge; the composition root maps the profile into it. */
export type BridgeInSource = { provider: "across"; apiUrl: string } | { provider: "fake"; fill: FakeFill }

/** `undefined` for a provider this build cannot bridge in with. */
export function createBridgeIn(source: BridgeInSource | { provider: string }): BridgeInProvider | undefined {
  if (source.provider === "across" && "apiUrl" in source) return new AcrossBridgeIn(source.apiUrl)
  if (source.provider === "fake" && "fill" in source) return new FakeBridgeIn(source.fill)
  return undefined
}
