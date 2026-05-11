/**
 * Cancel + Speed Up race types.
 *
 * Shared by SDK (wallet, proveCancel/proveSpeedUp) and front-core
 * (TxLifecycleService) — neither owns the underlying record types,
 * which live on TxRaceStorage. This module is types-only.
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
 * - **Replacement-leg kinds** describe a race leg: `"cancel"`, `"speedup"`.
 *   Stored on `TxRaceRecord.kind` and accepted by `TxLifecycleService.startRace`.
 *
 * Consumers should use the narrower aliases below rather than the bare
 * union — `OriginalFlowKind` for source-flow contexts and `ReplacementLegKind`
 * for race-leg contexts. The bare `TxKind` is kept for backward-compat and
 * for the `TerminalStateEvent` union which spans both roles by terminal state.
 */
export type TxKind =
  | "send"
  | "cancel"
  | "speedup"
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
 * Replacement-leg kinds — describe a race leg, never an original tx.
 * Used by `TxRaceRecord.kind`, `TxLifecycleService.startRace`, and the
 * race terminal-state events (mined-as-original, mined-as-replacement,
 * already-mined-skip, both-failed, submit-error).
 */
export type ReplacementLegKind = Extract<TxKind, "cancel" | "speedup">

/**
 * Joint terminal states for a Cancel/Speed Up race.
 *
 * - `cancelled-local`     — local-pipeline cancel; no on-chain race, no fee.
 *                           Only emitted from the wallet's sendTx catch on AbortError.
 * - `mined-as-original`   — original tx mined; replacement (cancel/speedup) lost.
 * - `mined-as-replacement`— replacement mined; original fenced via nullifier collision.
 * - `already-mined-skip`  — R6: original already mined when proveCancel/proveSpeedUp was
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
 * `submit-rejected-duplicate-nullifier-unknown` is R16's "node rejected with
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
 * Per-state kind narrowing:
 *
 * - `cancelled-local` is the user's local-prove cancel; its `kind` is the
 *   ORIGINAL flow that was cancelled (`"send" | "withdraw" | "paylink-create"
 *   | "paylink-claim" | "paylink-refund"`). Replacement-leg execution
 *   doesn't fire local-cancel.
 * - All race terminal states (`mined-as-original`, `mined-as-replacement`,
 *   `already-mined-skip`, `both-failed`, `submit-error`) describe a
 *   REPLACEMENT leg's outcome; their `kind` is `"cancel" | "speedup"`. The
 *   structural form `{ state: "mined-as-replacement", kind: "withdraw" }` is
 *   nonsensical and is rejected at compile time by this narrowing.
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
      kind: ReplacementLegKind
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
 * Compile-time guard: a value of this type proves the discriminated union is
 * well-formed. If a future contributor changes `TxRaceTerminalState` and
 * forgets to re-narrow the per-state kind, this type alias will break.
 *
 * Asserts:
 * - `cancelled-local` admits exactly the original-flow kinds.
 * - The race terminal states admit exactly the replacement-leg kinds.
 */
// Project the kind type out of each arm via `Extract` (no distributive
// conditionals over `infer`), then assert mutual subset with tuple wraps to
// prevent the inner conditionals from distributing across the union.
type _CancelledLocalKind = Extract<TerminalStateEvent, { state: "cancelled-local" }>["kind"]
type _RaceTerminalKind = Extract<
  TerminalStateEvent,
  { state: Exclude<TxRaceTerminalState, "cancelled-local"> }
>["kind"]

export type _AssertCancelledLocalIsOriginalFlowKind =
  [_CancelledLocalKind] extends [OriginalFlowKind]
    ? [OriginalFlowKind] extends [_CancelledLocalKind]
      ? true
      : never
    : never

export type _AssertRaceTerminalIsReplacementLegKind =
  [_RaceTerminalKind] extends [ReplacementLegKind]
    ? [ReplacementLegKind] extends [_RaceTerminalKind]
      ? true
      : never
    : never

// Force tsc to evaluate the assert types above. A type alias on its own is
// erased and never checked; binding it to a value at the module scope makes
// it a real assignment that fails compilation when the conditional collapses
// to `never` (i.e. when a future contributor breaks the union narrowing).
const _assertCancelledLocalIsOriginalFlowKind: _AssertCancelledLocalIsOriginalFlowKind = true
const _assertRaceTerminalIsReplacementLegKind: _AssertRaceTerminalIsReplacementLegKind = true
void _assertCancelledLocalIsOriginalFlowKind
void _assertRaceTerminalIsReplacementLegKind
