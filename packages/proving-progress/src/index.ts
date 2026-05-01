import { EventEmitter } from "eventemitter3"

import type {
  TerminalStateEvent,
  TxKind,
  TxRaceTerminalState,
} from "./race.js"

export {
  type TerminalStateEvent,
  type TxKind,
  type TxRaceErrorReason,
  type TxRaceTerminalState,
  type TxRaceTransitionalSignal,
} from "./race.js"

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
  /** Optional correlator added in U2 for the cancel/speed-up plan. */
  operationId?: string
}

// ─── Operation context (U2) ──────────────────────────────────────────────────

export type ProvingOperationContextState = "active" | "suspended"

/**
 * The wallet-process-wide single-flight registry for in-flight local proves.
 *
 * - `state: 'active'` is the normal in-flight state.
 * - `state: 'suspended'` is set by the wallet's `suspendCurrentProve` (R27)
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

/** Discriminated payload for the `parked-prove-status` event (R27). */
export type ParkedProveStatus = "none" | "pending" | "ready" | "failed"

/** Parked-prove status event payload — string is enough for U8 callers, but */
/** an object shape gives us room to add `reason` later without breaking subscribers. */
export interface ParkedProveStatusEvent {
  status: ParkedProveStatus
}

class ProvingProgressEmitter extends EventEmitter {
  // ─── Stage events (existing, unchanged) ─────────────────────────────────────

  emitStageStart(stage: ProvingStage, operationId?: string) {
    const ev: ProvingProgressEvent = { stage, startTime: Date.now() }
    if (operationId !== undefined) ev.operationId = operationId
    this.emit("stage-start", ev)
  }

  emitStageComplete(stage: ProvingStage, operationId?: string) {
    const payload: { stage: ProvingStage; operationId?: string } = { stage }
    if (operationId !== undefined) payload.operationId = operationId
    this.emit("stage-complete", payload)
  }

  emitReset() {
    this.emit("reset")
  }

  // ─── New (U2) ──────────────────────────────────────────────────────────────

  emitCancelRequested(operationId?: string) {
    this.emit("cancel-requested", { operationId })
  }

  /**
   * Emit a terminal-state event. Validated at runtime against the union shape
   * to defend against any caller that bypassed TS narrowing.
   */
  emitTerminalState(event: TerminalStateEvent) {
    // Defense-in-depth runtime guard. TS narrows this branch to `never` after
    // the && check, so we read kind via an unknown cast to perform the runtime
    // check without UB.
    const erased = event as { state: string; kind: string }
    if (erased.state === "cancelled-local" && erased.kind !== "send") {
      throw new Error(
        `terminal-state guard: cancelled-local is only valid for kind 'send', got '${erased.kind}'`,
      )
    }
    this.emit("terminal-state", event)
  }

  emitParkedProveStatus(status: ParkedProveStatus) {
    const ev: ParkedProveStatusEvent = { status }
    this.emit("parked-prove-status", ev)
  }

  // ─── Operation-context registry (U2) ───────────────────────────────────────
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

// ─── Hot-reload-safe singleton (Codex round-2 SHOULD-FIX) ────────────────────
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
