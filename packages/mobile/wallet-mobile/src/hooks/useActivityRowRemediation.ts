/**
 * `useActivityRowRemediation` — hook powering the activity-row Cancel
 * disclosure sheet (U11).
 *
 * Surface:
 *   - `canCancel`                    — gate flag reflecting (a) the row's
 *     `canShowCancel` (already aged-in by U10), (b) no cancel race already
 *     in flight, (c) no other prove in flight (cross-nonce guard, Codex
 *     round-1 finding #17), and (d) the persisted `PendingTxRecord` not
 *     TTL-evicted.
 *   - `disabledReason`               — when (c) is the reason for `false`,
 *     surface `'another-prove-in-progress' | 'draft-held'` so U12 can pick
 *     the appropriate copy.
 *   - `requestCancel()`              — call wallet.proveCancel, then hand
 *     off to TxLifecycleService.startRace.
 *   - `inFlight`                     — `'cancel' | null`. Reflects both
 *     the in-progress cancel prove (synthetic local state) and any
 *     persisted cancel race record (cold-launch).
 *   - `terminalState` / `transitionalSignal` / `isStillPending`              —
 *     proxied from `useTxRace`, filtered to the cancel leg only.
 *   - `error`                        — last error from `requestCancel`.
 *     `'no-pending-record' | 'prove-failed' | 'submit-failed'`.
 *
 * Stale-speedup contract: speed-up race records persisted by an earlier
 * build (front-core's `TxRaceRecord.kind` is intentionally still
 * `'cancel' | 'speedup'` so the SDK's `proveSpeedUp` primitive remains
 * exercised by tests for future in-app auto-retry) are filtered at this
 * hook's boundary. Every UI-facing field and eligibility gate reads from
 * the local `cancelRecord = record?.kind === 'cancel' ? record : null`,
 * so a stale speed-up record contributes nothing to the rendered DTO and
 * does not block cancel eligibility.
 *
 * The disclosure-sheet UX (confirm prompt) lives in U12 SwiftUI; the hook
 * is the data-and-action half. Disclosure sheet calls `requestCancel()` on
 * user confirmation.
 */

import { useCallback, useEffect, useMemo, useState } from "react"
import {
  useTxRace,
  usePendingTx,
  type TxLifecycleService,
} from "@obsidion/front-core"
// QueueStatus comes from `@obsidion/core/constants`; importing here directly
// keeps the test bundle path off `@obsidion/contracts`'s codegen-artifact
// imports — see app/(tabs)/activity.tsx for the same workaround and
// ci-mobile.yml for context.
import { QueueStatus } from "@obsidion/core/constants"
import type { ObsidionWallet, PendingTxRecord } from "@obsidion/sdk"
import {
  provingProgress,
  type ProvingOperationContext,
  type TxRaceErrorReason,
  type TxRaceTerminalState,
  type TxRaceTransitionalSignal,
} from "@obsidion/proving-progress"

// U4 (async-send): the pre-submit set used to gate the off-chain cancel
// branch. `wallet.sendTx` flips `detailedStatus` past these as it advances
// through `simulating → witgen → proving → mining`; the bridge in
// `TxLifecycleService.subscribeToProvingProgress` writes `MINING` *before*
// `aztecNode.sendTx` runs, so any value not in this set means submit is
// already in flight (or terminal) — falls through to the on-chain branch.
const PRE_SUBMIT_STATUSES: ReadonlySet<string> = new Set([
  QueueStatus.PENDING,
  QueueStatus.INITIALIZING,
  QueueStatus.SIGNING,
  QueueStatus.SIMULATING,
  QueueStatus.PROVING,
])

export type DisabledReason = "another-prove-in-progress" | "draft-held"

export type RemediationErrorReason =
  | "no-pending-record"
  | "prove-failed"
  | "submit-failed"

export interface RemediationError {
  reason: RemediationErrorReason
  message: string
}

export interface ActivityRowRemediationDeps {
  wallet: Pick<
    ObsidionWallet,
    | "proveCancel"
    | "pendingTxStore"
    // U4: pre-submit cancel uses the existing wallet escape-hatches.
    | "requestLocalCancel"
    | "discardParkedProve"
  >
  txLifecycleService: Pick<
    TxLifecycleService,
    | "startRace"
    | "cancelPreSubmitByQueueId"
    | "claimRaceInPrep"
    | "releaseRaceInPrep"
  >
  row: {
    canShowCancel: boolean
    submittedAt: number
    /**
     * U4+U5: synth-row identifying fields. Present for async-send rows
     * (synth row written at Confirm tap); absent for legacy rows that
     * pre-date async-send. When absent, only the post-submit branch can
     * fire — the pre-submit branch needs both `queueId` and an op id to
     * route the wallet's local-cancel + write CANCELLED to storage.
     */
    synthRow?: {
      queueId: string
      operationId?: string
      detailedStatus?: string
      /**
       * Live `txHash` for the row, sourced from the most recent storage
       * snapshot. Empty string until `patchTxHashForQueue` runs (which
       * fires AFTER `wallet.sendTx` returns inside usePaymentFlow's
       * `.then`). Required for the post-submit `wallet.proveCancel`
       * call — passing the row's `id` directly would use the queueId
       * during the MINING-pre-patch window, which `pendingTxStore.get`
       * would not match → `NoPendingTxRecord` thrown silently.
       */
      txHash?: string
    }
  }
}

export interface ActivityRowRemediation {
  canCancel: boolean
  disabledReason: DisabledReason | null
  requestCancel: () => Promise<void>
  inFlight: "cancel" | null
  /**
   * Phase of the in-flight remediation. `'preparing'` while the local prover
   * runs (no on-chain state yet); `'submitting'` after `node.sendTx` is
   * dispatched; `'racing'` once the polling loop is watching both legs.
   * Falls to `undefined` once the race terminates (`inFlight` flips to null).
   * Drives the SwiftUI button↔spinner toggle so the Cancel button doesn't
   * stay tappable mid-prove.
   */
  provingPhase: "preparing" | "submitting" | "racing" | undefined
  /**
   * Replacement-leg tx hash from the persisted cancel race record. Surfaced
   * so the activity-row detail sheet can render a "Cancelled by Tx ID" row
   * pointing at the cancel tx that actually mined.
   */
  replacementTxHash: string | undefined
  terminalState: TxRaceTerminalState | undefined
  /** Submit-error reason on the underlying race record (FIX-MED1). */
  errorReason: TxRaceErrorReason | undefined
  /**
   * Persisted cancel race kind — present once a cancel race has been
   * persisted; survives terminalization (inFlight goes back to null once
   * terminal). The terminal DTO uses this so post-terminal copy still
   * reads "cancel" rather than falling back to the row's base leg.
   * Speed-up records are filtered out at the hook boundary; this never
   * surfaces `'speedup'`.
   */
  terminalLeg: "cancel" | undefined
  transitionalSignal: TxRaceTransitionalSignal | undefined
  isStillPending: boolean
  error: RemediationError | null
}

const CANCEL_FEE_MULTIPLIER = 2.5

export function useActivityRowRemediation(
  originalTxHash: string,
  deps: ActivityRowRemediationDeps,
): ActivityRowRemediation {
  const { wallet, txLifecycleService, row } = deps

  // ─── Race subscription (U7) ─────────────────────────────────────────────
  const {
    record,
    terminalState: rawTerminalState,
    errorReason: rawErrorReason,
    transitionalSignal: rawTransitionalSignal,
    isStillPending: rawIsStillPending,
  } = useTxRace(originalTxHash)

  // Stale-speedup filter (round-3 / round-4 plan decision): front-core's
  // `TxRaceRecord.kind` is intentionally still `'cancel' | 'speedup'` so
  // the SDK's `proveSpeedUp` primitive remains exercised by tests. At
  // the mobile-hook boundary we narrow to cancel-only — any non-cancel
  // record contributes nothing to the rendered DTO and does not block
  // cancel eligibility. Every UI-facing field and every eligibility gate
  // in this hook reads from `cancelRecord`, not `record`.
  const cancelRecord =
    record !== null && record.kind === "cancel" ? record : null
  const terminalState = cancelRecord !== null ? rawTerminalState : undefined
  const errorReason = cancelRecord !== null ? rawErrorReason : undefined
  const transitionalSignal =
    cancelRecord !== null ? rawTransitionalSignal : undefined
  const isStillPending = cancelRecord !== null ? rawIsStillPending : false

  // ─── Pending-tx subscription (TTL eviction) ─────────────────────────────
  const pendingRecord = usePendingTx(wallet.pendingTxStore, originalTxHash)

  // ─── Cross-nonce guard view ─────────────────────────────────────────────
  //
  // H3 (cancel-tx review): `proving-progress` now emits a dedicated
  // `operation-context-change` event whenever the registry's context is
  // registered, state-changed (active ↔ suspended), or cleared. Subscribe
  // to that one event — no need to scrape unrelated prove-stage events.
  const [opContext, setOpContext] = useState<
    ProvingOperationContext | undefined
  >(() => provingProgress.getCurrentOperationContext())

  useEffect(() => {
    const onChange = (ev: { context: ProvingOperationContext | undefined }) => {
      setOpContext(ev.context)
    }
    provingProgress.on("operation-context-change", onChange)
    // Initial sync in case the context flipped between mount and effect.
    setOpContext(provingProgress.getCurrentOperationContext())
    return () => {
      provingProgress.off("operation-context-change", onChange)
    }
  }, [])

  // ─── Local in-flight state ──────────────────────────────────────────────
  //
  // `requestCancel` flips this synthetic flag during the prove → submit
  // window so the button disables even before the persisted race record
  // materializes. Cold-launch reads the persisted cancel record (if any)
  // to pre-populate.
  const [localInFlight, setLocalInFlight] = useState<"cancel" | null>(null)
  const [error, setError] = useState<RemediationError | null>(null)

  // Combine local + persisted into the public `inFlight`. The persisted
  // cancel race record (if any) takes precedence on cold-launch.
  const inFlight: "cancel" | null = useMemo(() => {
    if (localInFlight !== null) return localInFlight
    if (cancelRecord && cancelRecord.terminalState === undefined) return "cancel"
    return null
  }, [localInFlight, cancelRecord])

  // ─── Disabled-reason for the cross-nonce guard ──────────────────────────
  //
  // U4: ignore the row's OWN context. When the active prove is exactly the
  // op id this row owns, the context is what enables the pre-submit cancel
  // branch — not a "different prove blocking us" condition. Other op ids
  // still surface as "another-prove-in-progress" / "draft-held".
  const disabledReason: DisabledReason | null = useMemo(() => {
    if (!opContext) return null
    if (
      row.synthRow?.operationId !== undefined &&
      opContext.operationId === row.synthRow.operationId
    ) {
      return null
    }
    if (opContext.state === "active") return "another-prove-in-progress"
    if (opContext.state === "suspended") return "draft-held"
    return null
  }, [opContext, row.synthRow?.operationId])

  // ─── Gate flags (U4) ────────────────────────────────────────────────────
  //
  // Two independent eligibility branches:
  //
  //   - postSubmitEligible: existing path. Needs a persisted PendingTxRecord
  //     (so race tracking has somewhere to land), no race already running,
  //     and no other prove in flight (opContext === undefined). Used for
  //     Cancel during MINING/SENDING and for the entire Speed-Up surface.
  //
  //   - preSubmitEligible: new path (U4). The row's synth row exists, its
  //     `detailedStatus` is in the pre-submit set, AND the active prove
  //     context's op id matches the row's op id (so we know this is OUR
  //     in-flight prove, not someone else's). The wallet's
  //     `requestLocalCancel` writes CANCELLED to the row via
  //     `cancelPreSubmitByQueueId` — no PendingTxRecord required.
  //
  // The local in-flight flag disables both branches while a prove is
  // mid-flight so a stale-tap doesn't stack.
  const postSubmitEligible = useMemo(() => {
    if (cancelRecord !== null) return false
    if (opContext !== undefined) return false
    if (pendingRecord === undefined) return false
    if (localInFlight !== null) return false
    return true
  }, [cancelRecord, opContext, pendingRecord, localInFlight])

  const preSubmitEligible = useMemo(() => {
    if (localInFlight !== null) return false
    if (cancelRecord !== null) return false
    const synth = row.synthRow
    if (!synth || synth.operationId === undefined) return false
    if (!synth.detailedStatus || !PRE_SUBMIT_STATUSES.has(synth.detailedStatus)) {
      return false
    }
    if (!opContext || opContext.operationId !== synth.operationId) return false
    return true
  }, [localInFlight, cancelRecord, row.synthRow, opContext])

  const canCancel =
    (postSubmitEligible || preSubmitEligible) && row.canShowCancel === true

  // ─── Action: requestCancel ──────────────────────────────────────────────
  //
  // U4 cancel router: route to off-chain (pre-submit) or on-chain (post-submit)
  // based on the row's `detailedStatus`. The pre-submit branch is a
  // single-frame writer — it sets a synth-row CANCELLED status and emits the
  // terminal `cancelled-local` event; the wallet's prove may continue running
  // but its result is dropped on return.
  const requestCancel = useCallback(async (): Promise<void> => {
    const synth = row.synthRow

    if (localInFlight !== null) {
      // Mutual-exclusion / mid-flight defensive guard. UI should already
      // disable the button, but a race could still slip through.
      console.warn("[Cancel] BAIL: localInFlight is set", { localInFlight })
      return
    }

    // ─── Pre-submit branch (U4) ───────────────────────────────────────────
    if (
      synth !== undefined &&
      synth.operationId !== undefined &&
      synth.detailedStatus &&
      PRE_SUBMIT_STATUSES.has(synth.detailedStatus)
    ) {
      // Stale-callback guard: a prior tap already terminalized this row.
      if (synth.detailedStatus === QueueStatus.CANCELLED) {
        console.warn("[Cancel] BAIL: row already CANCELLED")
        return
      }

      // Defense-in-depth: the visibility gate (`preSubmitEligible`) already
      // checks `opContext.operationId === synth.operationId`, so the button
      // shouldn't be tappable for a non-active row. But `requestCancel` is
      // an exposed callback — if it's invoked anyway (stale callback,
      // programmatic call, future caller), refuse to terminalize a synth
      // row whose op id doesn't match the active prove. Otherwise we'd
      // mark THIS row CANCELLED while the user's actual in-flight prove
      // (a different op id) keeps running uninterrupted.
      const ctx = provingProgress.getCurrentOperationContext()
      if (ctx?.operationId !== synth.operationId) {
        console.warn("[Cancel] BAIL: opContext mismatch in pre-submit branch", {
          ctxOpId: ctx?.operationId,
          synthOpId: synth.operationId,
          ctxState: ctx?.state,
        })
        return
      }

      setError(null)
      // The row's own context is the in-flight prove. Off-chain cancel:
      //  - suspended → discard the parked prove (Back button stashed it)
      //  - active    → fire the abort signal (`requestLocalCancel`)
      try {
        if (ctx.state === "suspended") {
          wallet.discardParkedProve()
        } else {
          wallet.requestLocalCancel()
        }
      } catch (err) {
        // Defensive — neither call is documented to throw, but if they do
        // we still want the synth-row write to land below.
        console.warn(
          "[Cancel] pre-submit cancel call threw (continuing to terminalize row):",
          err,
        )
      }

      try {
        await txLifecycleService.cancelPreSubmitByQueueId(synth.queueId)
      } catch (err) {
        console.error("[Cancel] pre-submit: cancelPreSubmitByQueueId THREW", err)
        setError({
          reason: "submit-failed",
          message: err instanceof Error ? err.message : String(err),
        })
        return
      }

      // Emit terminal-state with `phase: "pre-submit"` so subscribers
      // (telemetry, the activity feed re-render hook) see it land first.
      // The required-op-id dedupe in `provingProgress.emitTerminalState`
      // suppresses the wallet's later catch emission for the same op id.
      //
      // U6: source the flow kind from the live operation context so the
      // compound dedupe key `cancelled-local:${kind}:${opId}` matches
      // the wallet's late-catch emit for non-send flows (withdraw,
      // paylink-create). The op-context's `kind` is typed as the broad
      // `TxKind` but for an original-flow prove it's always one of
      // `"send" | "withdraw" | "paylink-create"`. The runtime guard in
      // `emitTerminalState` rejects replacement-leg kinds (`cancel` /
      // `speedup`) on the cancelled-local branch — so a future bug that
      // registers a replacement-leg context surfaces loudly here rather
      // than masking via the prior hardcoded `"send"`.
      const flowKind =
        ctx.kind === "withdraw" || ctx.kind === "paylink-create"
          ? ctx.kind
          : "send"
      provingProgress.emitTerminalState({
        state: "cancelled-local",
        kind: flowKind,
        operationId: synth.operationId,
        phase: "pre-submit",
      })
      return
    }

    // ─── Post-submit branch (existing) ────────────────────────────────────
    setError(null)
    setLocalInFlight("cancel")

    // Resolve the real txHash to cancel against. The activity-row DTO
    // overloads `id` as `txHash || queueId || timestamp`. The bridge
    // (`subscribeToProvingProgress`) patches `row.synthRow.txHash`
    // synchronously when MINING fires — BEFORE `aztecNode.sendTx`. So
    // `liveTxHash` should be set as soon as the user can see MINING.
    const liveTxHash = row.synthRow?.txHash ?? originalTxHash
    if (!liveTxHash || liveTxHash === row.synthRow?.queueId) {
      console.error("[Cancel] BAIL: liveTxHash is empty or equals queueId", {
        liveTxHash,
        queueId: row.synthRow?.queueId,
      })
      setError({
        reason: "no-pending-record",
        message: "tx not yet on-chain — try again in a moment",
      })
      setLocalInFlight(null)
      return
    }

    // Race-in-prep claim: tell TxLifecycleService a race is being
    // prepared for this hash so the polling loop's `handlePendingOnly`
    // and `usePaymentFlow`'s `.then` SUCCESS write both bail during the
    // ~12-15s prove window. Placed AFTER the liveTxHash/queueId bail
    // (round-impl-review SHOULD-FIX 1) so a queue-id-only key never
    // gets stranded in the in-prep set. Cleared in the `finally` below;
    // also cleared explicitly on the post-claim early-bail paths
    // (no-pending-record after 5s wait, prove-failed) before they return.
    txLifecycleService.claimRaceInPrep(liveTxHash)

    // MINING window race (Codex round-N MUST-FIX 2): the wallet emits
    // `Mining` with `txHash` BEFORE `aztecNode.sendTx` runs and BEFORE
    // `persistPendingRecord` writes to `pendingTxStore`. So even with
    // the bridge-patched `liveTxHash`, the pending record may not exist
    // yet when the user taps Cancel during the early MINING window.
    // `wallet.proveCancel(liveTxHash)` would throw `NoPendingTxRecord`
    // silently. Wait for the record to materialize before proceeding.
    //
    // The wait is bounded — the gap between `aztecNode.sendTx` and
    // `persistPendingRecord` resolving is the duration of network submit
    // + one storage write (~hundreds of ms on testnet). 5s is a generous
    // ceiling; past that either the submit failed or the encrypted store
    // is genuinely stuck, and we'd rather surface a clear error.
    // Subscribe FIRST, then check. If the record landed between an initial
    // get() and a later subscribe(), we'd hang for the full timeout. By
    // subscribing before the recheck, any landing that happens during the
    // recheck still triggers `onUpdated` and resolves immediately.
    const target = liveTxHash.toLowerCase()
    let recordExists = await new Promise<PendingTxRecord | undefined>((resolve) => {
      let resolved = false
      const safeResolve = (rec: PendingTxRecord | undefined) => {
        if (resolved) return
        resolved = true
        resolve(rec)
      }
      const safeGet = () =>
        wallet.pendingTxStore.get(liveTxHash).then(
          (rec) => safeResolve(rec),
          () => safeResolve(undefined),
        )
      const unsubscribe = wallet.pendingTxStore.onUpdated((changedHash) => {
        if (changedHash.toLowerCase() === target) {
          clearTimeout(timer)
          unsubscribe()
          void safeGet()
        }
      })
      const timer = setTimeout(() => {
        unsubscribe()
        void safeGet()
      }, 5_000)
      // Initial check (after subscription is wired). If already present,
      // resolve immediately and tear down the subscription. If get() rejects,
      // safeGet falls through to safeResolve(undefined) so the outer promise
      // can't hang on an unhandled rejection.
      void wallet.pendingTxStore.get(liveTxHash).then(
        (rec) => {
          if (rec !== undefined) {
            clearTimeout(timer)
            unsubscribe()
            safeResolve(rec)
          }
          // Stay subscribed — onUpdated may still land. Timer also still armed.
        },
        () => {
          // Stay subscribed — onUpdated may still land. Timer also still armed.
        },
      )
    })
    if (recordExists === undefined) {
      console.error("[Cancel] BAIL: pending record not landed within 5s", { liveTxHash })
      setError({
        reason: "no-pending-record",
        message: "tx submit not yet confirmed — try again in a moment",
      })
      setLocalInFlight(null)
      txLifecycleService.releaseRaceInPrep(liveTxHash)
      return
    }

    let proveResult:
      | { skipped: "already-mined" }
      | { provenCancelTx: unknown; cancelTxHash: string }
    try {
      proveResult = (await wallet.proveCancel(liveTxHash)) as
        | { skipped: "already-mined" }
        | { provenCancelTx: unknown; cancelTxHash: string }
    } catch (err) {
      console.error("[Cancel] proveCancel THREW", {
        message: err instanceof Error ? err.message : String(err),
        name: err instanceof Error ? err.name : undefined,
      })
      const isMissing =
        err instanceof Error && err.message === "NoPendingTxRecord"
      setError({
        reason: isMissing ? "no-pending-record" : "prove-failed",
        message: isMissing
          ? "this payment is too old to cancel"
          : err instanceof Error
            ? err.message
            : String(err),
      })
      setLocalInFlight(null)
      txLifecycleService.releaseRaceInPrep(liveTxHash)
      return
    }

    try {
      if ("skipped" in proveResult) {
        await txLifecycleService.startRace(
          liveTxHash,
          "cancel",
          undefined,
          CANCEL_FEE_MULTIPLIER,
        )
      } else {
        // The wallet returns `ProvenTx`; `startRace` accepts the same shape
        // (`ProvenReplacementTx`). Cast through unknown to avoid a type-only
        // dep on the `ProvenReplacementTx` alias here — at runtime it's the
        // same `ProvenTx` instance the wallet just produced.
        await txLifecycleService.startRace(
          liveTxHash,
          "cancel",
          proveResult.provenCancelTx as unknown as Parameters<
            TxLifecycleService["startRace"]
          >[2],
          CANCEL_FEE_MULTIPLIER,
        )
      }
    } catch (err) {
      console.error("[Cancel] startRace THREW", {
        message: err instanceof Error ? err.message : String(err),
      })
      setError({
        reason: "submit-failed",
        message: err instanceof Error ? err.message : String(err),
      })
    } finally {
      setLocalInFlight(null)
      // Release the race-in-prep claim. Whether startRace succeeded (and
      // wrote the persisted race record that the SUCCESS writers also
      // consult) or failed, the in-memory claim is no longer needed.
      txLifecycleService.releaseRaceInPrep(liveTxHash)
    }
  }, [
    localInFlight,
    wallet,
    txLifecycleService,
    originalTxHash,
    row.synthRow,
    pendingRecord,
    cancelRecord,
    preSubmitEligible,
    postSubmitEligible,
    row.canShowCancel,
  ])

  // Derive proving phase. `preparing` covers the local prove window (the
  // hook flipped `localInFlight` but the race record either hasn't landed
  // or is still in `'submitting'`); `submitting` mirrors the persisted race
  // record while node.sendTx is in flight; `racing` covers the post-submit
  // polling window. Falls to undefined once the race terminates so the
  // activity sheet can swap back to the terminal pill.
  const provingPhase: "preparing" | "submitting" | "racing" | undefined =
    useMemo(() => {
      if (cancelRecord?.terminalState !== undefined) return undefined
      if (cancelRecord?.status === "racing") return "racing"
      if (cancelRecord?.status === "submitting") return "submitting"
      if (localInFlight !== null) return "preparing"
      return undefined
    }, [localInFlight, cancelRecord])

  return {
    canCancel,
    disabledReason,
    requestCancel,
    inFlight,
    provingPhase,
    replacementTxHash: cancelRecord?.replacementTxHash,
    terminalState,
    errorReason,
    // FIX-MED2: surface the persisted cancel race kind so terminal UI
    // keeps context even after `inFlight` flips to null at
    // terminalization. Speed-up records are filtered out at the hook
    // boundary by `cancelRecord`; this only surfaces `'cancel'`.
    terminalLeg: cancelRecord !== null ? "cancel" : undefined,
    transitionalSignal,
    isStillPending,
    error,
  }
}
