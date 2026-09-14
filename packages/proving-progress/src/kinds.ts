/**
 * Types for the `terminal-state` event proving-progress emits when a local
 * prove is aborted. Shared by the SDK wallet (emitter) and front-core's
 * TxLifecycleService (subscriber). Types-only.
 */

/**
 * The user's source flows. Every proving operation is one of these; the value
 * is stored on `BaseTransaction.kind`, passed as `wallet.sendTx`'s `opts.kind`,
 * and prefixes the operation id minted by `nextOperationId`.
 */
export type OriginalFlowKind =
  | "send"
  | "withdraw"
  | "paylink-create"
  | "paylink-claim"
  | "paylink-refund"

/** Kind discriminator of a proving operation. Identical to `OriginalFlowKind`. */
export type TxKind = OriginalFlowKind

/**
 * Terminal state of an aborted local prove. `cancelled-local` means the
 * pipeline was abandoned. Before submit nothing reaches the chain and no fee is
 * charged; after submit the tx may still land.
 */
export type TxRaceTerminalState = "cancelled-local"

/**
 * Pre-submit (off-chain abort, prove kept running but discarded) vs
 * post-submit (AbortError fired from inside the wallet's sendTx scope).
 */
export type CancelledLocalPhase = "pre-submit" | "post-submit"

/**
 * Payload of proving-progress's `terminal-state` event. `kind` is the flow
 * that was cancelled.
 *
 * `operationId` is REQUIRED so the dedupe inside `provingProgress.emitTerminalState`
 * can suppress the wallet's late catch emission once the activity-row router's
 * earlier `phase: 'pre-submit'` emission has landed.
 */
export type TerminalStateEvent = {
  state: "cancelled-local"
  kind: OriginalFlowKind
  operationId: string
  phase?: CancelledLocalPhase
}
