import type { EngineReply, OperationView } from "@obsidion/mobile-engine/protocol"
import type { EngineClient } from "../engineClient/engineClient.ts"

/** Where a send stands, read from the account's Operations as the web's notifications panel does. */
export type SendProgress =
  /** The page has not recorded the send's Operation yet. */
  | { state: "starting" }
  /** Proving. Leaving the app now loses the send. */
  | { state: "local" }
  /** The node has it: the sheet can close, and the chain decides. */
  | { state: "sent"; txHash: string }
  | { state: "settled"; txHash: string }
  | { state: "failed"; code: string }

/**
 * The send tapped at `tappedAt`: the newest user send that started since. The page runs one payment
 * at a time, so no other send can start in between.
 */
export function sendProgress(
  operations: readonly OperationView[] | undefined,
  tappedAt: number,
): SendProgress {
  const mine = operations
    ?.filter((r) => r.flow === "send" && !r.background && r.startedAt >= tappedAt)
    .sort((a, b) => b.startedAt - a.startedAt)[0]
  if (!mine) return { state: "starting" }
  switch (mine.state) {
    case "local":
      return { state: "local" }
    case "failed":
      return { state: "failed", code: mine.failure?.code ?? "tx.failed" }
    default:
      return { state: mine.state, txHash: mine.txHash ?? "" }
  }
}

/**
 * Starts a send and returns at once. The screen follows it through `client.store("operations")`
 * with `sendProgress`; the reply, once the transaction is in a block, only reports a failure the
 * Operation never recorded, such as a name that is not well formed.
 */
export function startSend(
  client: Pick<EngineClient, "requestSigned">,
  params: { tag: string; amount: string; note?: string },
): { tappedAt: number; reply: Promise<EngineReply<"sendToContact">> } {
  const tappedAt = Date.now()
  return { tappedAt, reply: client.requestSigned("sendToContact", params) }
}
