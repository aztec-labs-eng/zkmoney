import { EventEmitter } from "eventemitter3"

import type {
  OriginalFlowKind,
  TerminalStateEvent,
  TxKind,
  TxRaceTerminalState,
} from "./race.js"

export {
  type CancelledLocalPhase,
  type OriginalFlowKind,
  type ReplacementLegKind,
  type TerminalStateEvent,
  type TxKind,
  type TxRaceErrorReason,
  type TxRaceTerminalState,
  type TxRaceTransitionalSignal,
} from "./race.js"

const ORIGINAL_FLOW_KINDS: ReadonlySet<OriginalFlowKind> = new Set<OriginalFlowKind>([
  "send",
  "withdraw",
  "paylink-create",
  "paylink-claim",
  "paylink-refund",
])

// `ORIGINAL_FLOW_KINDS.has(value)` requires `value: OriginalFlowKind` under
// strict TS lib settings; the runtime guard receives `string` from the erased
// event payload. Use a typed predicate so the Set stays the narrow source of
// truth and the call site narrows correctly without spreading casts.
function isOriginalFlowKind(value: string): value is OriginalFlowKind {
  return (ORIGINAL_FLOW_KINDS as ReadonlySet<string>).has(value)
}

// ─── Stages (existing) ────────────────────────────────────────────────────────

export const ProvingStage = {
  Simulating: "simulating",
  Witgen: "witgen",
  Proving: "proving",
  Mining: "mining",
} as const

export type ProvingStage = (typeof ProvingStage)[keyof typeof ProvingStage]

export interface ProvingProgressEvent {
  stage: ProvingStage
  startTime: number
  /** Optional correlator for the cancel/speed-up plan. */
  operationId?: string
  /**
   * Optional real on-chain `txHash`, populated only when the wallet emits
   * `Mining` (it computes the hash from the proven tx BEFORE
   * `aztecNode.sendTx` runs). The `TxLifecycleService` bridge picks this
   * up and calls `patchTxHashForQueue` synchronously so the synth row
   * acquires its real hash the moment the cancel-eligible mempool window
   * opens — without waiting for `usePaymentFlow.then` (which only fires
   * after the entire `sendToken` pipeline including `waitForTx`, by
   * which point on-chain RBF is already too late).
   */
  txHash?: string
}

// ─── Operation context ──────────────────────────────────────────────────────

export type ProvingOperationContextState = "active" | "suspended"

/**
 * The wallet-process-wide single-flight registry for in-flight local proves.
 *
 * - `state: 'active'` is the normal in-flight state.
 * - `state: 'suspended'` is set by the wallet's `suspendCurrentProve`
 *   so a stray `requestLocalCancel` cannot kill a parked prove. The wallet
 *   flips it back to `'active'` via `setOperationContextState` when the
 *   parked-fast-path begins submission.
 * - `submitStarted` flips true once `node.sendTx` is dispatched and stays
 *   true until the post-submit persist write resolves. Scope-scoped (not
 *   wallet-instance-scoped, see H4 in the cancel-tx review): a stale prior
 *   scope finishing concurrently with a new scope cannot stomp this flag.
 *   `wallet.suspendCurrentProve` reads this to refuse a too-late suspend.
 */
export interface ProvingOperationContext {
  abortController: AbortController
  operationId: string
  kind: TxKind
  state: ProvingOperationContextState
  submitStarted: boolean
}

/** H3: Payload for the `operation-context-change` event. `context: undefined` */
/** signals the registry was cleared. */
export interface OperationContextChangeEvent {
  context: ProvingOperationContext | undefined
}

/** Discriminated payload for the `parked-prove-status` event. */
export type ParkedProveStatus = "none" | "pending" | "ready" | "failed"

/** Parked-prove status event payload — string is enough for callers, but */
/** an object shape gives us room to add `reason` later without breaking subscribers. */
export interface ParkedProveStatusEvent {
  status: ParkedProveStatus
}

/**
 * Per-op stage snapshot. The detail-sheet stage feed reads this on mount so
 * it can render the live timeline even after dismiss/re-mount during prove,
 * because `EventEmitter.on('stage-start' | 'stage-complete')` only delivers
 * NEW events — listeners that mounted late would otherwise miss the history.
 */
export interface StageSnapshot {
  /** Last `stage-start` event seen for this op id, if any. */
  stage: ProvingStage | null
  /** Stages that have fired `stage-complete` for this op id. */
  completed: Record<ProvingStage, boolean>
}

const emptyCompletedStages = (): Record<ProvingStage, boolean> => ({
  [ProvingStage.Simulating]: false,
  [ProvingStage.Witgen]: false,
  [ProvingStage.Proving]: false,
  [ProvingStage.Mining]: false,
})

const STAGE_SNAPSHOT_TERMINAL_TTL_MS = 5 * 60 * 1000

class ProvingProgressEmitter extends EventEmitter {
  // ─── Per-op stage snapshot map ──────────────────────────────────────────────
  //
  // Tracks the last-known stage + completed-stages set for each op id so the
  // detail sheet's stage-feed hook can rebuild identical UI on re-mount.
  // Lifecycle:
  //   - `emitStageStart(stage, opId)`     → updates snapshot[opId].stage
  //   - `emitStageComplete(stage, opId)`  → updates snapshot[opId].completed
  //   - `registerOperationContext({...})` → resets snapshot for that op id
  //   - `emitTerminalState({operationId})`→ marks the snapshot for TTL eviction
  //   - `emitReset()`                     → clears all snapshots
  //   - `clearOperationContext()`         → does NOT clear the snapshot. The
  //     normal-path `withProvingScope.finally` clears the registry context
  //     before the wallet's submit/mining work completes; clearing snapshots
  //     here would lose the user-visible stage history while the wallet is
  //     still progressing.
  //
  // Eviction policy: pin snapshots whose op id has no terminal-state emit yet
  // (active prove); apply 5-min TTL only to terminal snapshots. Memory is
  // bounded by the wallet's single-flight invariant.
  private stageSnapshots: Map<string, StageSnapshot> = new Map()
  private terminalSnapshotEvictAt: Map<string, number> = new Map()

  private getOrCreateSnapshot(operationId: string): StageSnapshot {
    let snap = this.stageSnapshots.get(operationId)
    if (snap === undefined) {
      snap = { stage: null, completed: emptyCompletedStages() }
      this.stageSnapshots.set(operationId, snap)
    }
    return snap
  }

  private gcExpiredSnapshots(now: number): void {
    if (this.terminalSnapshotEvictAt.size === 0) return
    for (const [opId, evictAt] of this.terminalSnapshotEvictAt.entries()) {
      if (evictAt <= now) {
        this.stageSnapshots.delete(opId)
        this.terminalSnapshotEvictAt.delete(opId)
        // Dedupe keys are compound `cancelled-local:${kind}:${opId}`, so a
        // bare `delete(opId)` would no-op and leak. Iterate possible
        // original-flow kinds — the at-most-one entry is removed regardless
        // of which kind fired the cancelled-local emission.
        for (const kind of ORIGINAL_FLOW_KINDS) {
          this.terminalEmissions.delete(`cancelled-local:${kind}:${opId}`)
        }
      }
    }
  }

  /**
   * Read a per-op-id stage snapshot for hook re-mount continuity. Returns
   * `null` if no snapshot exists for this op id (no stage events have fired
   * yet, or the snapshot was evicted post-terminal). Callers should fall back
   * to reading the synth row's persisted `detailedStatus` in that case.
   */
  getCurrentStageSnapshot(operationId: string): StageSnapshot | null {
    this.gcExpiredSnapshots(Date.now())
    const snap = this.stageSnapshots.get(operationId)
    if (snap === undefined) return null
    return { stage: snap.stage, completed: { ...snap.completed } }
  }

  // ─── Stage events ──────────────────────────────────────────────────────────

  emitStageStart(stage: ProvingStage, operationId?: string, txHash?: string) {
    const ev: ProvingProgressEvent = { stage, startTime: Date.now() }
    if (operationId !== undefined) {
      ev.operationId = operationId
      const snap = this.getOrCreateSnapshot(operationId)
      snap.stage = stage
    }
    if (txHash !== undefined) ev.txHash = txHash
    this.emit("stage-start", ev)
  }

  emitStageComplete(stage: ProvingStage, operationId?: string) {
    const payload: { stage: ProvingStage; operationId?: string } = { stage }
    if (operationId !== undefined) {
      payload.operationId = operationId
      const snap = this.getOrCreateSnapshot(operationId)
      snap.completed[stage] = true
    }
    this.emit("stage-complete", payload)
  }

  emitReset() {
    this.stageSnapshots.clear()
    this.terminalSnapshotEvictAt.clear()
    this.terminalEmissions.clear()
    this.emit("reset")
  }

  // ─── New ───────────────────────────────────────────────────────────────────

  emitCancelRequested(operationId?: string) {
    this.emit("cancel-requested", { operationId })
  }

  /**
   * Bracket a manual signing ceremony — emitted around the native passkey /
   * WebAuthn assertion (a system modal whose duration depends on the user, not
   * the prover). UIs that show a time-based proving affordance (e.g. a fixed
   * "Cancel (Ns)" countdown) should PAUSE it between `signing-start` and
   * `signing-end` so the manual signature isn't counted against the estimate.
   * Best-effort and stage-agnostic; `signing-end` fires even if the assertion throws or is
   * cancelled, with `failed` set so a UI that leaves on it can stay for the error instead.
   */
  emitSigningStart(operationId?: string) {
    this.emit("signing-start", { operationId })
  }

  emitSigningEnd(operationId?: string, failed?: boolean) {
    this.emit("signing-end", { operationId, failed })
  }

  /**
   * Per-op-id terminal emission tracker for `cancelled-local` dedupe.
   * The activity-row pre-submit cancel-router emits `cancelled-local` first
   * (with `phase: 'pre-submit'`); the wallet's `sendTx` AbortError catch then
   * emits a second `cancelled-local` (without `phase`) for the same op id.
   * Without dedupe, subscribers that pick up the second event lose the
   * `phase` discriminator. We dedupe `cancelled-local` only — other terminal
   * states have a single emit site each and don't need this protection.
   */
  private terminalEmissions: Set<string> = new Set()

  /**
   * Emit a terminal-state event. Validated at runtime against the union shape
   * to defend against any caller that bypassed TS narrowing.
   *
   * Dedupes `cancelled-local` by `(state, kind, operationId)` — the first
   * emission for a given op id wins. Subsequent identical emissions are
   * dropped. Other terminal states pass through unconditionally.
   *
   * On any terminal-state for `operationId`, the per-op stage snapshot is
   * marked for TTL eviction (5 minutes); it stays readable so detail sheets
   * opened immediately after terminal still show the full timeline.
   */
  emitTerminalState(event: TerminalStateEvent) {
    // Defense-in-depth runtime guard. TS narrows this branch to `never` after
    // the && check, so we read kind via an unknown cast to perform the runtime
    // check without UB.
    const erased = event as { state: string; kind: string; operationId?: string }
    if (erased.state === "cancelled-local") {
      if (!isOriginalFlowKind(erased.kind)) {
        throw new Error(
          `terminal-state guard: cancelled-local is only valid for original-flow kinds (send | withdraw | paylink-create | paylink-claim | paylink-refund), got '${erased.kind}'`,
        )
      }
      if (erased.operationId === undefined) {
        throw new Error(
          "terminal-state guard: cancelled-local requires operationId",
        )
      }
      // Dedupe key includes kind so a future emission for the same operationId
      // under a different kind cannot collide. Today op-ids are minted per
      // (kind, sequence) so cross-kind collisions are not expected, but the
      // key is the right shape regardless.
      const dedupeKey = `cancelled-local:${erased.kind}:${erased.operationId}`
      if (this.terminalEmissions.has(dedupeKey)) {
        // Already emitted for this op id — drop the duplicate so a later
        // wallet-catch emission can't erase the activity-row router's
        // `phase: 'pre-submit'` discriminator.
        return
      }
      this.terminalEmissions.add(dedupeKey)
    }

    // Mark snapshot for eviction post-terminal. The snapshot itself stays
    // readable — only the TTL is set.
    if (erased.operationId !== undefined) {
      this.terminalSnapshotEvictAt.set(
        erased.operationId,
        Date.now() + STAGE_SNAPSHOT_TERMINAL_TTL_MS,
      )
    }
    this.emit("terminal-state", event)
  }

  emitParkedProveStatus(status: ParkedProveStatus) {
    const ev: ParkedProveStatusEvent = { status }
    this.emit("parked-prove-status", ev)
  }

  // ─── Operation-context registry ────────────────────────────────────────────
  //
  // Single-flight enforcement for local proves. Replaces the earlier
  // free-floating setAbortSignal that any caller could stomp.

  private operationContext: ProvingOperationContext | undefined

  /**
   * Register a context atomically. Throws `LocalProvingInFlight` if a context
   * is already present. The wallet's `withProvingScope` is the only legitimate
   * caller; everyone else reads via `getCurrentOperationContext`.
   *
   * H3 (cancel-tx review): emit `operation-context-change` AFTER the
   * registration succeeds so subscribers can re-derive cross-nonce
   * activity-row disabled state without polling unrelated stage events.
   */
  registerOperationContext(ctx: ProvingOperationContext): void {
    if (this.operationContext !== undefined) {
      const err = new Error("LocalProvingInFlight")
      err.name = "LocalProvingInFlight"
      throw err
    }
    this.operationContext = ctx
    // Reset the snapshot for this op id so a re-confirm with the same op id
    // starts fresh. Normal usage mints a new id every send, but a caller
    // could in theory reuse one across retries.
    this.stageSnapshots.delete(ctx.operationId)
    this.terminalSnapshotEvictAt.delete(ctx.operationId)
    // Clear any prior dedupe entry for this (kind, opId) — kind comes from
    // the registered context so withdraw / paylink-create reuses don't
    // collide with a stale `cancelled-local:send:<id>` entry.
    this.terminalEmissions.delete(`cancelled-local:${ctx.kind}:${ctx.operationId}`)
    this.emit("operation-context-change", { context: ctx })
  }

  /**
   * Read accessor. Returns the live context object — callers may inspect
   * `state` to decide between hard-abort and suspend semantics, but must
   * NOT mutate it directly. Use `setOperationContextState` for state changes.
   */
  getCurrentOperationContext(): ProvingOperationContext | undefined {
    return this.operationContext
  }

  /** Convenience reader for callers that only need the operationId. */
  getCurrentOperationId(): string | undefined {
    return this.operationContext?.operationId
  }

  /**
   * Mutate the registered context's `state` field. Used by:
   * - `wallet.suspendCurrentProve` to flip 'active' → 'suspended'
   * - the wallet's parked-fast-path entry to flip 'suspended' → 'active'
   *
   * No-op if no context is registered. H3: emits `operation-context-change`
   * on a real state transition so subscribers see the suspend/resume flip
   * without scraping prove-stage events.
   */
  setOperationContextState(state: ProvingOperationContextState): void {
    if (this.operationContext === undefined) return
    if (this.operationContext.state === state) return
    this.operationContext.state = state
    this.emit("operation-context-change", { context: this.operationContext })
  }

  /**
   * Clear the registered context. Invariant: only the registering caller
   * (wallet's `withProvingScope` finally, the parked-fast-path's finally,
   * or `wallet.discardParkedProve`) calls this in its cleanup path.
   *
   * H3: emit `operation-context-change` with `context: undefined` so
   * subscribers can re-enable cross-nonce remediation buttons.
   */
  clearOperationContext(): void {
    if (this.operationContext === undefined) return
    this.operationContext = undefined
    this.emit("operation-context-change", { context: undefined })
  }
}

// ─── Hot-reload-safe singleton ───────────────────────────────────────────────
//
// Metro hot-reload re-evaluates this module, which would orphan any context
// registered by the prior module instance. Pin the singleton to globalThis so
// it survives re-evaluation; in RN dev the dispose hook clears any stale
// context before the next module instance boots. Production builds skip the
// dispose hook entirely.

const GLOBAL_KEY = "__obsidionProvingProgress" as const

interface GlobalWithProvingProgress {
  [GLOBAL_KEY]?: ProvingProgressEmitter
}

const globalWithProvingProgress = globalThis as unknown as GlobalWithProvingProgress

export const provingProgress: ProvingProgressEmitter =
  globalWithProvingProgress[GLOBAL_KEY] ??
  (globalWithProvingProgress[GLOBAL_KEY] = new ProvingProgressEmitter())

// Best-effort hot-reload safety. `module.hot` is only present under bundlers
// that expose the HMR API (Metro / webpack dev); production builds skip this.
const maybeModule = (globalThis as unknown as { module?: { hot?: { dispose?: (cb: () => void) => void } } }).module
if (maybeModule?.hot?.dispose) {
  maybeModule.hot.dispose(() => {
    provingProgress.clearOperationContext()
  })
}
