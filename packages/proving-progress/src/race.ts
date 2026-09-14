/**
 * Cancel race types.
 *
 * Shared by SDK (wallet, proveCancel) and front-core (TxLifecycleService) —
 * neither owns the underlying record types, which live on TxRaceStorage.
 * This module is types-only.
 */

/**
 * Full union of tx-kind discriminators used across proving-progress, wallet,
 * lifecycle service, and activity feed. Two roles share this enum:
 *
 * - **Original-flow kinds** describe the user's source flow: `"send"`,
 *   `"withdraw"`, `"paylink-create"`, `"paylink-claim"`, `"paylink-refund"`.
 *   Stored on `BaseTransaction.kind`, threaded through `wallet.sendTx`'s
 *   `opts.kind`, used by `nextOperationId` and the activity-row hook's
 *   pre-submit terminal emit.
 *
 * - `"cancel"` describes the replacement leg of a race rather than a source
 *   flow. It is a valid `nextOperationId` and `PendingTxRecord` kind, but
 *   never an `OriginalFlowKind`.
 *
 * Source-flow contexts should take `OriginalFlowKind` rather than the bare
 * union.
 */
export type TxKind =
  | "send"
  | "cancel"
  | "withdraw"
  | "paylink-create"
  | "paylink-claim"
  | "paylink-refund"

/**
 * Original-flow kinds — describe the user's source flow. Used by
 * `BaseTransaction.kind`, `wallet.sendTx`'s `opts.kind`, `nextOperationId`,
 * and the activity-row hook's pre-submit `cancelled-local` emission.
 */
export type OriginalFlowKind = Extract<
  TxKind,
  "send" | "withdraw" | "paylink-create" | "paylink-claim" | "paylink-refund"
>

/**
 * Joint terminal states for a cancel race.
 *
 * - `cancelled-local`     — local-pipeline cancel; no on-chain race, no fee.
 *                           Only emitted from the wallet's sendTx catch on AbortError.
 * - `mined-as-original`   — original tx mined; the cancel leg lost.
 * - `mined-as-replacement`— replacement mined; original fenced via nullifier collision.
 * - `already-mined-skip`  — original already mined when proveCancel was
 *                           invoked, so no replacement was submitted (no fee charged).
 * - `both-failed`         — both legs reached non-success terminal state.
 * - `submit-error`        — the replacement tx never made it past node.sendTx.
 */
export type TxRaceTerminalState =
  | "cancelled-local"
  | "mined-as-original"
  | "mined-as-replacement"
  | "already-mined-skip"
  | "both-failed"
  | "submit-error"

/**
 * Reason populated alongside `submit-error` terminal state.
 * `submit-rejected-duplicate-nullifier-unknown` is the "node rejected with
 * duplicate-nullifier but neither leg mined yet — keep polling" case.
 */
export type TxRaceErrorReason =
  | "submit-rejected-duplicate-nullifier-unknown"
  | "submit-rejected-other"
  | "original-tx-expired"

/**
 * Pre-submit (off-chain abort, prove kept running but discarded) vs
 * post-submit (AbortError fired from inside the wallet's sendTx scope).
 * Only meaningful for `cancelled-local`.
 */
export type CancelledLocalPhase = "pre-submit" | "post-submit"

/**
 * Discriminated union for proving-progress's `terminal-state` event payload.
 *
 * `cancelled-local` is the user's local-prove cancel; its `kind` is the
 * ORIGINAL flow that was cancelled. The race terminal states
 * (`mined-as-original`, `mined-as-replacement`, `already-mined-skip`,
 * `both-failed`, `submit-error`) all describe the cancel leg's outcome and
 * carry no kind of their own.
 *
 * `operationId` is REQUIRED for `cancelled-local` so the dedupe inside
 * `provingProgress.emitTerminalState` can correctly suppress the wallet's
 * late catch emission once the activity-row router's earlier `phase: 'pre-submit'`
 * emission has landed. Other terminal states have a single emit site each
 * and don't need dedupe; their `operationId` stays optional for back-compat.
 */
export type TerminalStateEvent =
  | {
      state: "cancelled-local"
      kind: OriginalFlowKind
      operationId: string
      phase?: CancelledLocalPhase
    }
  | {
      state: Exclude<TxRaceTerminalState, "cancelled-local">
      reason?: TxRaceErrorReason
      operationId?: string
    }

/**
 * Transitional signals exposed during a race that hasn't reached terminal yet.
 * Not stored — derived from per-leg receipt evidence on each polling tick.
 */
export type TxRaceTransitionalSignal =
  | "original-reverted"
  | "replacement-tx-reverted"
  | "replacement-tx-dropped"
  | "rpc-issue"

/**
 * Compile-time guard: a value of this type proves the `cancelled-local` arm
 * still admits exactly the original-flow kinds. If a future contributor
 * widens it, this type alias collapses to `never`.
 */
// Project the kind type out of the arm via `Extract` (no distributive
// conditionals over `infer`), then assert mutual subset with tuple wraps to
// prevent the inner conditionals from distributing across the union.
type _CancelledLocalKind = Extract<TerminalStateEvent, { state: "cancelled-local" }>["kind"]

export type _AssertCancelledLocalIsOriginalFlowKind =
  [_CancelledLocalKind] extends [OriginalFlowKind]
    ? [OriginalFlowKind] extends [_CancelledLocalKind]
      ? true
      : never
    : never

// Force tsc to evaluate the assert type above. A type alias on its own is
// erased and never checked; binding it to a value at the module scope makes
// it a real assignment that fails compilation when the conditional collapses
// to `never`.
const _assertCancelledLocalIsOriginalFlowKind: _AssertCancelledLocalIsOriginalFlowKind = true
void _assertCancelledLocalIsOriginalFlowKind
