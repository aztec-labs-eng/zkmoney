import { useCallback, useRef, type RefObject } from "react"
import { makeAbortError } from "@obsidion/sdk"
import {
  type Deferred,
  type LazyPreparePhase,
  LAZY_PREPARE_TTL_MS,
  makeDeferred,
  lazyLog,
} from "./lazyStart"

/**
 * The speculative runner: the flow's `startSend` / `startWithdraw`. Runs the
 * send pipeline (sync + sim + TEE finalize) behind the confirm gate. It writes
 * the returned `prepareAwaitingGateRef` `true`/`false` around its gate-park
 * boundary (the hook never touches that write; it only reads the ref in
 * `teardownPrepare`).
 */
export type RunPrepare = (gate: Deferred<void>) => void | Promise<void>

export interface LazyPrepareConfig {
  /**
   * Flip the flow's UI to "sending" on Confirm. SEND: `setFlowStep("sending")` +
   * `setFlowError("")`; WITHDRAW: `setStep("sending")` + `setErrorMessage("")`.
   */
  beginSending: () => void
  /**
   * The eager-fallback drain guard — `true` when a fresh eager run may start (no
   * prior send in flight / draining). SEND:
   * `!(confirmInFlightRef.current || confirmContextRef.current !== null)`;
   * WITHDRAW: `!(inFlightRef.current || pendingDraftRef.current)`.
   */
  canStartEager: () => boolean
  /**
   * Flow-specific teardown of the speculative row. Invoked by `teardownPrepare`
   * before the gate reject. Performs, in order: the always-run attempt-ref
   * invalidation, the awaiting-gate-only row cleanup, and the reentrance-guard
   * reset. Running the reentrance reset before the gate reject is microtask-safe:
   * the reject schedules the awaiter's catch as a microtask, so this synchronous
   * body runs to completion first.
   */
  teardownRow: (args: { awaitingGate: boolean }) => void
  /**
   * Optional flow qualifier inserted into the bench-gated `[LazySim]` logs
   * (WITHDRAW logs "... withdraw ..."; SEND logs no qualifier). Pass `"withdraw"`
   * or omit.
   */
  logLabel?: string
}

export interface LazyPrepareHandle {
  /**
   * Register the speculative runner. Call during render, after the runner is
   * defined — the runner closes over this hook's returned `prepareAwaitingGateRef`
   * (and, SEND-only, `settleConfirmed`), so it cannot be passed at hook
   * instantiation.
   */
  registerRunPrepare: (run: RunPrepare) => void
  /**
   * Single-flight arm for the given fingerprint. Call from the flow's
   * confirm-step effect. No-op while already speculative on the same fingerprint;
   * tears down a stale-fingerprint speculative run before arming a fresh one.
   */
  armPrepare: (fp: string) => void
  /** Confirm tap: resolve a live speculative gate, else the eager fallback. */
  resolveConfirm: () => void
  /**
   * Tear down a speculative prepare (dismiss / TTL / input-change / left-confirm /
   * reset / background). No-op unless `phase === "speculative"` — never cancels a
   * confirmed run.
   */
  teardownPrepare: (reason: string) => void
  /** Clear prepare state on a confirmed success terminal (SEND only). */
  settleConfirmed: () => void
  /** Read the current phase for the flow's dismiss / reset branches. */
  getPhase: () => LazyPreparePhase | null
  /** The awaiting-gate ref the runner writes at its gate-park boundary. */
  prepareAwaitingGateRef: RefObject<boolean>
}

/**
 * Shared lazy-start / speculative-confirm-gate orchestration for the SEND
 * (`usePaymentFlow`) and WITHDRAW (`useWithdrawFlow`) flows. Owns the five lazy
 * refs, the single-flight prepare-arm, the confirm-resolve, the TTL, and
 * `teardownPrepare`, parameterized by the handful of points where the two flows
 * genuinely differ. Each flow keeps its own confirm-step `useEffect` (the
 * re-arm-loop hazard lives in the effect deps); only the imperative logic is
 * shared. The returned handles are identity-stable across renders, so listing
 * them in a flow's effect dep array never re-triggers the effect.
 *
 * See DESIGN.md §3.7. PAYLINK (`SendFundsLinkNative`) deliberately stays on its
 * own per-attempt model and does not use this hook.
 */
export function useLazyPrepare(config: LazyPrepareConfig): LazyPrepareHandle {
  // The five lazy refs (owned here) + the runner ref.
  const prepareGateRef = useRef<Deferred<void> | null>(null)
  const preparePhaseRef = useRef<LazyPreparePhase | null>(null)
  const prepareFingerprintRef = useRef<string | null>(null)
  const prepareTtlTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  // True only while the runner is parked on `await gate.promise` (post-prep,
  // pre-sign). Partitions row-cancellation ownership: the pre-prep window is the
  // runner's resume-checks' job; the parked-on-gate window is `teardownPrepare`'s.
  const prepareAwaitingGateRef = useRef<boolean>(false)
  const runPrepareRef = useRef<RunPrepare | null>(null)

  // Latest-ref the config callbacks so every returned handle stays an empty-dep
  // (identity-stable) useCallback while still calling the freshest closures.
  const beginSendingRef = useRef(config.beginSending)
  beginSendingRef.current = config.beginSending
  const canStartEagerRef = useRef(config.canStartEager)
  canStartEagerRef.current = config.canStartEager
  const teardownRowRef = useRef(config.teardownRow)
  teardownRowRef.current = config.teardownRow

  const label = config.logLabel ? " " + config.logLabel : ""
  const labelRef = useRef(label)
  labelRef.current = label

  const registerRunPrepare = useCallback((run: RunPrepare) => {
    runPrepareRef.current = run
  }, [])

  const teardownPrepare = useCallback((reason: string) => {
    if (preparePhaseRef.current !== "speculative") return
    preparePhaseRef.current = null
    prepareFingerprintRef.current = null
    if (prepareTtlTimerRef.current) {
      clearTimeout(prepareTtlTimerRef.current)
      prepareTtlTimerRef.current = null
    }
    // Flow-specific row cleanup (attempt-ref invalidate → awaiting-gate row
    // cleanup → reentrance reset) before the gate reject.
    teardownRowRef.current({ awaitingGate: prepareAwaitingGateRef.current })
    // Reject the gate: the runner's `await gate.promise` throws AbortError and
    // the wallet's pre-sign gate rejects, releasing the anchor pin via its finally.
    prepareGateRef.current?.reject(makeAbortError())
    prepareGateRef.current = null
    prepareAwaitingGateRef.current = false
    lazyLog("teardownPrepare" + labelRef.current + " reason=" + reason)
  }, [])

  const armPrepare = useCallback(
    (fp: string) => {
      // Already preparing this exact input while still live → no-op. The
      // `phase === "speculative"` conjunct is load-bearing: a matching
      // fingerprint against a stale "confirmed" phase must still re-arm.
      if (preparePhaseRef.current === "speculative" && prepareFingerprintRef.current === fp) {
        return
      }
      // A live speculative prepare for a stale input → tear it down first.
      if (preparePhaseRef.current === "speculative") teardownPrepare("input-change")
      const gate = makeDeferred<void>()
      // Mark the gate's rejection handled — a teardown can reject it before the
      // runner threads `gate.promise` into the SDK (StrictMode / quick dismiss),
      // which would otherwise surface as an unhandled rejection. The real
      // consumer (the runner's `await gate.promise`) still sees the rejection.
      gate.promise.catch(() => {})
      prepareGateRef.current = gate
      preparePhaseRef.current = "speculative"
      prepareFingerprintRef.current = fp
      if (prepareTtlTimerRef.current) clearTimeout(prepareTtlTimerRef.current)
      prepareTtlTimerRef.current = setTimeout(() => teardownPrepare("ttl"), LAZY_PREPARE_TTL_MS)
      lazyLog("prepare start" + labelRef.current + " fp=" + fp)
      void runPrepareRef.current?.(gate)
    },
    [teardownPrepare],
  )

  const resolveConfirm = useCallback(() => {
    const gate = prepareGateRef.current
    if (gate && preparePhaseRef.current === "speculative") {
      // Disarm teardown BEFORE opening the gate so no dismiss/unmount in the
      // same tick can cancel the now-confirmed run.
      preparePhaseRef.current = "confirmed"
      if (prepareTtlTimerRef.current) {
        clearTimeout(prepareTtlTimerRef.current)
        prepareTtlTimerRef.current = null
      }
      beginSendingRef.current()
      lazyLog("confirm" + labelRef.current + " (gate opened)")
      gate.resolve()
      return
    }
    // Eager fallback: no live speculative prepare (TTL expired, or Confirm tapped
    // before the effect armed). Match the runner's drain guard BEFORE flipping
    // the UI, so a Confirm tapped while a prior run is draining is a no-op.
    if (!canStartEagerRef.current()) return
    const eager = makeDeferred<void>()
    eager.resolve()
    preparePhaseRef.current = "confirmed"
    prepareGateRef.current = eager
    beginSendingRef.current()
    lazyLog("confirm" + labelRef.current + " (eager — no speculative prepare)")
    void runPrepareRef.current?.(eager)
  }, [])

  const settleConfirmed = useCallback(() => {
    // Clear prepare state on a confirmed success terminal so a later confirm
    // screen doesn't read a stale "confirmed" phase.
    preparePhaseRef.current = null
    prepareGateRef.current = null
    prepareAwaitingGateRef.current = false
  }, [])

  const getPhase = useCallback(() => preparePhaseRef.current, [])

  return {
    registerRunPrepare,
    armPrepare,
    resolveConfirm,
    teardownPrepare,
    settleConfirmed,
    getPhase,
    prepareAwaitingGateRef,
  }
}

/**
 * Route a confirm-surface dismiss (the modal X / swipe-down) by prepare phase.
 * A dismiss landing while the run is already `"confirmed"` — the brief window
 * after Confirm before the UI flips to "sending" — must route to the in-flight
 * cancel path (`onConfirmed`), never a bare teardown, or it would orphan a real
 * send. Any other phase is still speculative and takes the plain teardown
 * (`onSpeculative`).
 */
export function routeConfirmDismiss(
  phase: LazyPreparePhase | null,
  handlers: { onConfirmed: () => void; onSpeculative: () => void },
): void {
  if (phase === "confirmed") {
    handlers.onConfirmed()
    return
  }
  handlers.onSpeculative()
}
