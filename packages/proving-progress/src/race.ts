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
 * Discriminated union for proving-progress's `terminal-state` event payload.
 *
 * `cancelled-local` is only valid for `kind: 'send'` — the local-prove cancel
 * path doesn't apply to cancel-leg or speedup-leg execution. The Exclude
 * narrowing prevents `{ state: 'cancelled-local', kind: 'speedup' }` at compile
 * time; the runtime guard at the emit boundary catches any caller bypassing TS.
 */
export type TerminalStateEvent =
  | { state: "cancelled-local"; kind: "send" }
  | {
      state: Exclude<TxRaceTerminalState, "cancelled-local">
      kind: TxKind
      reason?: TxRaceErrorReason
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
