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
import type { ObsidionWallet } from "@obsidion/sdk"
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
    "startRace" | "cancelPreSubmitByQueueId"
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
    if (localInFlight !== null) {
      // Mutual-exclusion / mid-flight defensive guard. UI should already
      // disable the button, but a race could still slip through.
      return
    }

    // ─── Pre-submit branch (U4) ───────────────────────────────────────────
    const synth = row.synthRow
    if (
      synth !== undefined &&
      synth.operationId !== undefined &&
      synth.detailedStatus &&
      PRE_SUBMIT_STATUSES.has(synth.detailedStatus)
    ) {
      // Stale-callback guard: a prior tap already terminalized this row.
      if (synth.detailedStatus === QueueStatus.CANCELLED) return

      setError(null)
      // The row's own context is the in-flight prove. Off-chain cancel:
      //  - suspended → discard the parked prove (Back button stashed it)
      //  - active    → fire the abort signal (`requestLocalCancel`)
      //  - cleared / different op → nothing to suspend; the synth-row write
      //    below is enough to terminalize.
      const ctx = provingProgress.getCurrentOperationContext()
      if (ctx?.operationId === synth.operationId) {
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
            "[useActivityRowRemediation] pre-submit cancel call threw:",
            err,
          )
        }
      }

      try {
        await txLifecycleService.cancelPreSubmitByQueueId(synth.queueId)
      } catch (err) {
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
      return
    }

    // ─── Post-submit branch (existing) ────────────────────────────────────
    setError(null)
    setLocalInFlight("cancel")
    let proveResult:
      | { skipped: "already-mined" }
      | { provenCancelTx: unknown; cancelTxHash: string }
    try {
      proveResult = (await wallet.proveCancel(originalTxHash)) as
        | { skipped: "already-mined" }
        | { provenCancelTx: unknown; cancelTxHash: string }
    } catch (err) {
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
      return
    }

    try {
      if ("skipped" in proveResult) {
        await txLifecycleService.startRace(
          originalTxHash,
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
          originalTxHash,
          "cancel",
          proveResult.provenCancelTx as unknown as Parameters<
            TxLifecycleService["startRace"]
          >[2],
          CANCEL_FEE_MULTIPLIER,
        )
      }
    } catch (err) {
      setError({
        reason: "submit-failed",
        message: err instanceof Error ? err.message : String(err),
      })
    } finally {
      setLocalInFlight(null)
    }
  }, [localInFlight, wallet, txLifecycleService, originalTxHash, row.synthRow])

  // ─── Action: requestSpeedUp ─────────────────────────────────────────────
  const requestSpeedUp = useCallback(
    async (multiplier: 1.5 | 2 | 3): Promise<void> => {
      if (localInFlight !== null) {
        return
      }
      // Defensive UI-level guard — U12 hides the button when
      // `canShowSpeedUp === false`, but a hook-bug or stale-tap could still
      // land here. Surface a friendly error rather than throwing into the
      // wallet's prove path.
      if (row.canShowSpeedUp !== true) {
        setError({
          reason: "prove-failed",
          message: "wait a few seconds before speeding up",
        })
        return
      }
      if (multiplier !== 1.5 && multiplier !== 2 && multiplier !== 3) {
        setError({
          reason: "prove-failed",
          message: `invalid multiplier: ${String(multiplier)}`,
        })
        return
      }

      setError(null)
      setLocalInFlight("speedup")
      let proveResult:
        | { skipped: "already-mined" }
        | { provenSpeedUpTx: unknown; speedUpTxHash: string }
      try {
        proveResult = (await wallet.proveSpeedUp(originalTxHash, multiplier)) as
          | { skipped: "already-mined" }
          | { provenSpeedUpTx: unknown; speedUpTxHash: string }
      } catch (err) {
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
        return
      }

      try {
        if ("skipped" in proveResult) {
          await txLifecycleService.startRace(
            originalTxHash,
            "speedup",
            undefined,
            multiplier,
          )
        } else {
          await txLifecycleService.startRace(
            originalTxHash,
            "speedup",
            proveResult.provenSpeedUpTx as unknown as Parameters<
              TxLifecycleService["startRace"]
            >[2],
            multiplier,
          )
        }
      } catch (err) {
        setError({
          reason: "submit-failed",
          message: err instanceof Error ? err.message : String(err),
        })
      } finally {
        setLocalInFlight(null)
      }
    },
    [localInFlight, row.canShowSpeedUp, wallet, txLifecycleService, originalTxHash],
  )

  return {
    canCancel,
    canSpeedUp,
    disabledReason,
    requestCancel,
    requestSpeedUp,
    inFlight,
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
