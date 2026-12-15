/** Which requests ask the app for a passkey's signature: the one list the page and Swift both read. */
import type { EngineMethod, EngineRequests } from "../protocol"

/**
 * The requests that send a transaction: `true` when every call signs, or, for a flow's action
 * request, the action that signs. The build writes it beside the page as `signing.json`, and the
 * app's native module opens a signing window only for a request it allows (internal-docs/mobile/README.md,
 * "Signing a payment").
 */
export const signedRequests = {
  send: true,
  createPaylink: true,
  claimPaylink: true,
  cancelPaylink: true,
  withdraw: true,
  moveSavings: true,
  recoverDeposit: true,
  fundDeposit: true,
} as const satisfies {
  [M in EngineMethod]?: true | Extract<EngineRequests[M]["params"], { action: string }>["action"]
}
