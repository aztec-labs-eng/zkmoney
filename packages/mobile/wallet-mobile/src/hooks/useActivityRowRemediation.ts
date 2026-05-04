/**
 * `useActivityRowRemediation` — hook powering the activity-row Cancel and
 * Speed Up disclosure sheets (U11).
 *
 * Surface:
 *   - `canCancel` / `canSpeedUp`     — gate flags reflecting (a) the row's
 *     `canShowCancel` / `canShowSpeedUp` (already aged-in by U10), (b) no
 *     race-leg already in flight for this nonce, (c) no other prove in
 *     flight (cross-nonce guard, Codex round-1 finding #17), and (d) the
 *     persisted `PendingTxRecord` not TTL-evicted.
 *   - `disabledReason`               — when (c) is the reason for `false`,
 *     surface `'another-prove-in-progress' | 'draft-held'` so U12 can pick
 *     the appropriate copy.
 *   - `requestCancel()` / `requestSpeedUp(multiplier)` — call wallet.proveCancel
 *     / wallet.proveSpeedUp, then hand off to TxLifecycleService.startRace.
 *     Mutually exclusive — `inFlight !== null` rejects the other path.
 *   - `inFlight`                     — `'cancel' | 'speedup' | null`. Reflects
 *     both the in-progress prove (synthetic local state) and any persisted
 *     race record (cold-launch).
 *   - `terminalState` / `transitionalSignal` / `isStillPending`              —
 *     proxied from `useTxRace`.
 *   - `error`                        — last error from `requestCancel` /
 *     `requestSpeedUp`. `'no-pending-record' | 'prove-failed' | 'submit-failed'`.
 *
 * The disclosure-sheet UX (confirm prompts, multiplier picker) lives in U12
 * SwiftUI; the hook is the data-and-action half. Disclosure sheet calls
 * `requestCancel()` / `requestSpeedUp(2)` on user confirmation.
 */

import { useCallback, useEffect, useMemo, useState } from "react"
import {
  useTxRace,
  usePendingTx,
  type TxLifecycleService,
} from "@obsidion/front-core"
import { QueueStatus } from "@obsidion/sdk"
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
    | "proveSpeedUp"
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
    canShowSpeedUp: boolean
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
  canSpeedUp: boolean
  disabledReason: DisabledReason | null
  requestCancel: () => Promise<void>
  requestSpeedUp: (multiplier: 1.5 | 2 | 3) => Promise<void>
  inFlight: "cancel" | "speedup" | null
  /**
   * Phase of the in-flight remediation. `'preparing'` while the local prover
   * runs (no on-chain state yet); `'submitting'` after `node.sendTx` is
   * dispatched; `'racing'` once the polling loop is watching both legs.
   * Falls to `undefined` once the race terminates (`inFlight` flips to null).
   * Drives the SwiftUI button↔spinner toggle in the activity-row remediation
   * section so the Cancel/Speed Up buttons don't stay tappable mid-prove.
   */
  provingPhase: "preparing" | "submitting" | "racing" | undefined
  /**
   * Replacement-leg tx hash from the persisted race record. Surfaced so the
   * activity-row detail sheet can render a "Cancelled by" / "Replaced by"
   * row pointing at the cancel/speedup tx that actually mined.
   */
  replacementTxHash: string | undefined
  terminalState: TxRaceTerminalState | undefined
  /** Submit-error reason on the underlying race record (FIX-MED1). */
  errorReason: TxRaceErrorReason | undefined
  /**
   * Persisted race kind — the leg that actually ran. Survives terminalization
   * (inFlight goes back to null once terminal). FIX-MED2 (cancel-tx review
   * round-2): the terminal DTO needs this to render replacement-vs-original
   * copy correctly; without it, falling back to the row's base leg (`send`)
   * loses context.
   */
  terminalLeg: "cancel" | "speedup" | undefined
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
    terminalState,
    errorReason,
    transitionalSignal,
    isStillPending,
  } = useTxRace(originalTxHash)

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
  // Local `requestCancel` / `requestSpeedUp` flips this synthetic flag during
  // the prove → submit window so the buttons disable mutually-exclusively
  // even before the persisted race record materializes. Cold-launch reads the
  // persisted record's `kind` to pre-populate.
  const [localInFlight, setLocalInFlight] = useState<"cancel" | "speedup" | null>(null)
  const [error, setError] = useState<RemediationError | null>(null)

  // Combine local + persisted into the public `inFlight`. The persisted race
  // record (if any) takes precedence on cold-launch — its `kind` mirrors
  // whichever path was taken.
  const inFlight: "cancel" | "speedup" | null = useMemo(() => {
    if (localInFlight !== null) return localInFlight
    if (record && record.terminalState === undefined) return record.kind
    return null
  }, [localInFlight, record])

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
    if (record !== null) return false
    if (opContext !== undefined) return false
    if (pendingRecord === undefined) return false
    if (localInFlight !== null) return false
    return true
  }, [record, opContext, pendingRecord, localInFlight])

  const preSubmitEligible = useMemo(() => {
    if (localInFlight !== null) return false
    if (record !== null) return false
    const synth = row.synthRow
    if (!synth || synth.operationId === undefined) return false
    if (!synth.detailedStatus || !PRE_SUBMIT_STATUSES.has(synth.detailedStatus)) {
      return false
    }
    if (!opContext || opContext.operationId !== synth.operationId) return false
    return true
  }, [localInFlight, record, row.synthRow, opContext])

  const canCancel =
    (postSubmitEligible || preSubmitEligible) && row.canShowCancel === true
  // Speed-Up stays post-submit-only — it requires a real txHash to race
  // against, which the synth row (txHash === "") does not have.
  const canSpeedUp = postSubmitEligible && row.canShowSpeedUp === true

  // ─── Action: requestCancel ──────────────────────────────────────────────
  //
  // U4 cancel router: route to off-chain (pre-submit) or on-chain (post-submit)
  // based on the row's `detailedStatus`. The pre-submit branch is a
  // single-frame writer — it sets a synth-row CANCELLED status and emits the
  // terminal `cancelled-local` event; the wallet's prove may continue running
  // but its result is dropped on return.
  const requestCancel = useCallback(async (): Promise<void> => {
    const tStart = Date.now()
    const synth = row.synthRow
    const ctxAtEntry = provingProgress.getCurrentOperationContext()
    console.log("[Cancel] requestCancel ENTER", {
      originalTxHash,
      localInFlight,
      synth: synth
        ? {
            queueId: synth.queueId,
            operationId: synth.operationId,
            detailedStatus: synth.detailedStatus,
            txHash: synth.txHash,
          }
        : undefined,
      opContext: ctxAtEntry
        ? {
            operationId: ctxAtEntry.operationId,
            state: ctxAtEntry.state,
            submitStarted: ctxAtEntry.submitStarted,
          }
        : undefined,
      pendingRecordIsSet: pendingRecord !== undefined,
      record: record !== null,
      preSubmitEligible,
      postSubmitEligible,
      rowCanShowCancel: row.canShowCancel,
    })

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
      console.log("[Cancel] entering PRE-SUBMIT branch", {
        detailedStatus: synth.detailedStatus,
      })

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
          console.log("[Cancel] pre-submit: calling wallet.discardParkedProve")
          wallet.discardParkedProve()
        } else {
          console.log("[Cancel] pre-submit: calling wallet.requestLocalCancel")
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
        console.log("[Cancel] pre-submit: cancelPreSubmitByQueueId", {
          queueId: synth.queueId,
        })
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
      provingProgress.emitTerminalState({
        state: "cancelled-local",
        kind: "send",
        operationId: synth.operationId,
        phase: "pre-submit",
      })
      console.log("[Cancel] pre-submit: DONE", {
        elapsedMs: Date.now() - tStart,
      })
      return
    }

    // ─── Post-submit branch (existing) ────────────────────────────────────
    console.log("[Cancel] entering POST-SUBMIT branch", {
      synthDetailedStatus: synth?.detailedStatus,
      reason: !synth
        ? "no synth row"
        : synth.detailedStatus &&
            !PRE_SUBMIT_STATUSES.has(synth.detailedStatus)
          ? "detailedStatus past pre-submit"
          : "synth.operationId missing",
    })
    setError(null)
    setLocalInFlight("cancel")

    // Resolve the real txHash to cancel against. The activity-row DTO
    // overloads `id` as `txHash || queueId || timestamp`. The bridge
    // (`subscribeToProvingProgress`) patches `row.synthRow.txHash`
    // synchronously when MINING fires — BEFORE `aztecNode.sendTx`. So
    // `liveTxHash` should be set as soon as the user can see MINING.
    const liveTxHash = row.synthRow?.txHash ?? originalTxHash
    console.log("[Cancel] resolved liveTxHash", {
      synthTxHash: row.synthRow?.txHash,
      originalTxHash,
      liveTxHash,
      queueId: row.synthRow?.queueId,
    })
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
    const tWaitStart = Date.now()
    console.log("[Cancel] checking pendingTxStore + subscribing", { target })
    let recordExists = await new Promise<PendingTxRecord | undefined>((resolve) => {
      let resolved = false
      const safeResolve = (rec: PendingTxRecord | undefined, via: string) => {
        if (resolved) return
        resolved = true
        console.log("[Cancel] pending wait resolved", {
          via,
          elapsedMs: Date.now() - tWaitStart,
          recordPresent: rec !== undefined,
        })
        resolve(rec)
      }
      const safeGet = (via: string) =>
        wallet.pendingTxStore.get(liveTxHash).then(
          (rec) => safeResolve(rec, via),
          (err) => {
            console.warn("[Cancel] pendingTxStore.get rejected", { via, err })
            safeResolve(undefined, `${via}-rejected`)
          },
        )
      const unsubscribe = wallet.pendingTxStore.onUpdated((changedHash) => {
        if (changedHash.toLowerCase() === target) {
          clearTimeout(timer)
          unsubscribe()
          void safeGet("onUpdated")
        }
      })
      const timer = setTimeout(() => {
        unsubscribe()
        void safeGet("timeout-recheck")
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
            safeResolve(rec, "initial-get")
          } else {
            console.log("[Cancel] initial get returned undefined; awaiting onUpdated or 5s timeout")
          }
        },
        (err) => {
          console.warn("[Cancel] initial pendingTxStore.get rejected", { err })
          // Stay subscribed — onUpdated may still land. Timer also still armed.
        },
      )
    })
    if (recordExists === undefined) {
      console.error(
        "[Cancel] BAIL: pending record not landed within 5s",
        { liveTxHash, elapsedMs: Date.now() - tStart },
      )
      setError({
        reason: "no-pending-record",
        message: "tx submit not yet confirmed — try again in a moment",
      })
      setLocalInFlight(null)
      txLifecycleService.releaseRaceInPrep(liveTxHash)
      return
    }

    console.log("[Cancel] calling wallet.proveCancel", {
      liveTxHash,
      elapsedMs: Date.now() - tStart,
    })
    let proveResult:
      | { skipped: "already-mined" }
      | { provenCancelTx: unknown; cancelTxHash: string }
    try {
      proveResult = (await wallet.proveCancel(liveTxHash)) as
        | { skipped: "already-mined" }
        | { provenCancelTx: unknown; cancelTxHash: string }
      console.log("[Cancel] proveCancel SUCCESS", {
        result: "skipped" in proveResult ? "already-mined" : "proven",
        cancelTxHash: "skipped" in proveResult ? undefined : proveResult.cancelTxHash,
        elapsedMs: Date.now() - tStart,
      })
    } catch (err) {
      console.error("[Cancel] proveCancel THREW", {
        message: err instanceof Error ? err.message : String(err),
        name: err instanceof Error ? err.name : undefined,
        elapsedMs: Date.now() - tStart,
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
      console.log("[Cancel] starting race via TxLifecycleService.startRace", {
        liveTxHash,
        skipped: "skipped" in proveResult,
      })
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
      console.log("[Cancel] startRace SUCCESS", {
        elapsedMs: Date.now() - tStart,
      })
    } catch (err) {
      console.error("[Cancel] startRace THREW", {
        message: err instanceof Error ? err.message : String(err),
        elapsedMs: Date.now() - tStart,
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
      console.log("[Cancel] requestCancel EXIT", {
        totalElapsedMs: Date.now() - tStart,
      })
    }
  }, [
    localInFlight,
    wallet,
    txLifecycleService,
    originalTxHash,
    row.synthRow,
    pendingRecord,
    record,
    preSubmitEligible,
    postSubmitEligible,
    row.canShowCancel,
  ])

  // ─── Action: requestSpeedUp ─────────────────────────────────────────────
  //
  // Speed-up parity with requestCancel (round-2 cancel-tx review): mirrors
  // the liveTxHash resolution from synthRow + 5s pending-record wait so the
  // 1s test-mode threshold doesn't trip the MINING-pre-patch race that
  // cancel learned about in earlier rounds. Also adds the symmetric
  // [SpeedUp] log floor so smoke-test traces diff cleanly against [Cancel].
  const requestSpeedUp = useCallback(
    async (multiplier: 1.5 | 2 | 3): Promise<void> => {
      const tStart = Date.now()
      const synth = row.synthRow
      const ctxAtEntry = provingProgress.getCurrentOperationContext()
      console.log("[SpeedUp] requestSpeedUp ENTER", {
        originalTxHash,
        multiplier,
        localInFlight,
        synth: synth
          ? {
              queueId: synth.queueId,
              operationId: synth.operationId,
              detailedStatus: synth.detailedStatus,
              txHash: synth.txHash,
            }
          : undefined,
        opContext: ctxAtEntry
          ? {
              operationId: ctxAtEntry.operationId,
              state: ctxAtEntry.state,
              submitStarted: ctxAtEntry.submitStarted,
            }
          : undefined,
        pendingRecordIsSet: pendingRecord !== undefined,
        record: record !== null,
        postSubmitEligible,
        rowCanShowSpeedUp: row.canShowSpeedUp,
      })

      if (localInFlight !== null) {
        console.warn("[SpeedUp] BAIL: localInFlight is set", { localInFlight })
        return
      }
      // Defensive UI-level guard — U12 hides the button when
      // `canShowSpeedUp === false`, but a hook-bug or stale-tap could still
      // land here. Surface a friendly error rather than throwing into the
      // wallet's prove path.
      if (row.canShowSpeedUp !== true) {
        console.warn("[SpeedUp] BAIL: row.canShowSpeedUp is false")
        setError({
          reason: "prove-failed",
          message: "wait a few seconds before speeding up",
        })
        return
      }
      if (multiplier !== 1.5 && multiplier !== 2 && multiplier !== 3) {
        console.warn("[SpeedUp] BAIL: invalid multiplier", { multiplier })
        setError({
          reason: "prove-failed",
          message: `invalid multiplier: ${String(multiplier)}`,
        })
        return
      }

      // Resolve the real txHash to race against. Mirror cancel's resolution
      // so async-send synth rows whose `id` is still the queueId during the
      // MINING-pre-patch window get the patched real hash. At the 1s test
      // threshold this race is dramatically more likely than at 20s.
      const liveTxHash = row.synthRow?.txHash ?? originalTxHash
      console.log("[SpeedUp] resolved liveTxHash", {
        synthTxHash: row.synthRow?.txHash,
        originalTxHash,
        liveTxHash,
        queueId: row.synthRow?.queueId,
      })
      if (!liveTxHash || liveTxHash === row.synthRow?.queueId) {
        console.error("[SpeedUp] BAIL: liveTxHash is empty or equals queueId", {
          liveTxHash,
          queueId: row.synthRow?.queueId,
        })
        setError({
          reason: "no-pending-record",
          message: "tx not yet on-chain — try again in a moment",
        })
        return
      }

      setError(null)
      setLocalInFlight("speedup")

      // Race-in-prep claim — see requestCancel for full rationale. Closes
      // the SUCCESS-flicker window during the ~12-15s prove that runs
      // before `startRace` persists a TxRaceRecord.
      txLifecycleService.claimRaceInPrep(liveTxHash)

      // 5s MINING-window pending-record wait, mirrored from cancel
      // (useActivityRowRemediation.ts requestCancel). Subscribe FIRST then
      // get(): if the record landed between an initial get() and a later
      // subscribe(), we'd hang for the full timeout. By subscribing first,
      // any landing during the recheck still triggers `onUpdated` and
      // resolves immediately.
      const target = liveTxHash.toLowerCase()
      const tWaitStart = Date.now()
      console.log("[SpeedUp] checking pendingTxStore + subscribing", { target })
      const recordExists = await new Promise<PendingTxRecord | undefined>(
        (resolve) => {
          let resolved = false
          const safeResolve = (rec: PendingTxRecord | undefined, via: string) => {
            if (resolved) return
            resolved = true
            console.log("[SpeedUp] pending wait resolved", {
              via,
              elapsedMs: Date.now() - tWaitStart,
              recordPresent: rec !== undefined,
            })
            resolve(rec)
          }
          const safeGet = (via: string) =>
            wallet.pendingTxStore.get(liveTxHash).then(
              (rec) => safeResolve(rec, via),
              (err) => {
                console.warn("[SpeedUp] pendingTxStore.get rejected", { via, err })
                safeResolve(undefined, `${via}-rejected`)
              },
            )
          const unsubscribe = wallet.pendingTxStore.onUpdated((changedHash) => {
            if (changedHash.toLowerCase() === target) {
              clearTimeout(timer)
              unsubscribe()
              void safeGet("onUpdated")
            }
          })
          const timer = setTimeout(() => {
            unsubscribe()
            void safeGet("timeout-recheck")
          }, 5_000)
          void wallet.pendingTxStore.get(liveTxHash).then(
            (rec) => {
              if (rec !== undefined) {
                clearTimeout(timer)
                unsubscribe()
                safeResolve(rec, "initial-get")
              } else {
                console.log(
                  "[SpeedUp] initial get returned undefined; awaiting onUpdated or 5s timeout",
                )
              }
            },
            (err) => {
              console.warn("[SpeedUp] initial pendingTxStore.get rejected", { err })
            },
          )
        },
      )
      if (recordExists === undefined) {
        console.error(
          "[SpeedUp] BAIL: pending record not landed within 5s",
          { liveTxHash, elapsedMs: Date.now() - tStart },
        )
        setError({
          reason: "no-pending-record",
          message: "tx submit not yet confirmed — try again in a moment",
        })
        setLocalInFlight(null)
        txLifecycleService.releaseRaceInPrep(liveTxHash)
        return
      }

      console.log("[SpeedUp] calling wallet.proveSpeedUp", {
        liveTxHash,
        multiplier,
        elapsedMs: Date.now() - tStart,
      })
      let proveResult:
        | { skipped: "already-mined" }
        | { provenSpeedUpTx: unknown; speedUpTxHash: string }
      try {
        proveResult = (await wallet.proveSpeedUp(liveTxHash, multiplier)) as
          | { skipped: "already-mined" }
          | { provenSpeedUpTx: unknown; speedUpTxHash: string }
        console.log("[SpeedUp] proveSpeedUp SUCCESS", {
          result: "skipped" in proveResult ? "already-mined" : "proven",
          speedUpTxHash:
            "skipped" in proveResult ? undefined : proveResult.speedUpTxHash,
          elapsedMs: Date.now() - tStart,
        })
      } catch (err) {
        console.error("[SpeedUp] proveSpeedUp THREW", {
          message: err instanceof Error ? err.message : String(err),
          name: err instanceof Error ? err.name : undefined,
          elapsedMs: Date.now() - tStart,
        })
        const isMissing =
          err instanceof Error && err.message === "NoPendingTxRecord"
        setError({
          reason: isMissing ? "no-pending-record" : "prove-failed",
          message: isMissing
            ? "this payment is too old to speed up"
            : err instanceof Error
              ? err.message
              : String(err),
        })
        setLocalInFlight(null)
        txLifecycleService.releaseRaceInPrep(liveTxHash)
        return
      }

      try {
        console.log("[SpeedUp] starting race via TxLifecycleService.startRace", {
          liveTxHash,
          skipped: "skipped" in proveResult,
          multiplier,
        })
        if ("skipped" in proveResult) {
          await txLifecycleService.startRace(
            liveTxHash,
            "speedup",
            undefined,
            multiplier,
          )
        } else {
          await txLifecycleService.startRace(
            liveTxHash,
            "speedup",
            proveResult.provenSpeedUpTx as unknown as Parameters<
              TxLifecycleService["startRace"]
            >[2],
            multiplier,
          )
        }
        console.log("[SpeedUp] startRace SUCCESS", {
          elapsedMs: Date.now() - tStart,
        })
      } catch (err) {
        console.error("[SpeedUp] startRace THREW", {
          message: err instanceof Error ? err.message : String(err),
          elapsedMs: Date.now() - tStart,
        })
        setError({
          reason: "submit-failed",
          message: err instanceof Error ? err.message : String(err),
        })
      } finally {
        setLocalInFlight(null)
        // Release the race-in-prep claim. Same pattern as cancel — once
        // startRace has either succeeded (persisted record takes over)
        // or failed, the in-memory claim is no longer load-bearing.
        txLifecycleService.releaseRaceInPrep(liveTxHash)
        console.log("[SpeedUp] requestSpeedUp EXIT", {
          totalElapsedMs: Date.now() - tStart,
        })
      }
    },
    [
      localInFlight,
      row.canShowSpeedUp,
      row.synthRow,
      wallet,
      txLifecycleService,
      originalTxHash,
      pendingRecord,
      record,
      postSubmitEligible,
    ],
  )

  // Derive proving phase. `preparing` covers the local prove window (the
  // hook flipped `localInFlight` but the race record either hasn't landed
  // or is still in `'submitting'`); `submitting` mirrors the persisted race
  // record while node.sendTx is in flight; `racing` covers the post-submit
  // polling window. Falls to undefined once the race terminates so the
  // activity sheet can swap back to the terminal pill.
  const provingPhase: "preparing" | "submitting" | "racing" | undefined =
    useMemo(() => {
      if (record?.terminalState !== undefined) return undefined
      if (record?.status === "racing") return "racing"
      if (record?.status === "submitting") return "submitting"
      if (localInFlight !== null) return "preparing"
      return undefined
    }, [localInFlight, record])

  return {
    canCancel,
    canSpeedUp,
    disabledReason,
    requestCancel,
    requestSpeedUp,
    inFlight,
    provingPhase,
    replacementTxHash: record?.replacementTxHash,
    terminalState,
    errorReason,
    // FIX-MED2: surface the persisted race kind so terminal UI keeps context
    // even after `inFlight` flips to null at terminalization.
    terminalLeg: record?.kind,
    transitionalSignal,
    isStillPending,
    error,
  }
}
