/**
 * Cancel + Speed Up race types.
 *
 * Shared by SDK (wallet, proveCancel/proveSpeedUp) and front-core
 * (TxLifecycleService) — neither owns the underlying record types,
 * which live on TxRaceStorage. This module is types-only.
 */

export type TxKind = "send" | "cancel" | "speedup"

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
 * `cancelled-local` is only valid for `kind: 'send'` — the local-prove cancel
 * path doesn't apply to cancel-leg or speedup-leg execution. The Exclude
 * narrowing prevents `{ state: 'cancelled-local', kind: 'speedup' }` at compile
 * time; the runtime guard at the emit boundary catches any caller bypassing TS.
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
      kind: "send"
      operationId: string
      phase?: CancelledLocalPhase
    }
  | {
      state: Exclude<TxRaceTerminalState, "cancelled-local">
      kind: TxKind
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
 * forgets to re-narrow `cancelled-local`, this type alias will break.
 */
export type _AssertCancelledLocalSendOnly =
  TerminalStateEvent extends { state: "cancelled-local"; kind: infer K }
    ? K extends "send"
      ? true
      : never
    : never
