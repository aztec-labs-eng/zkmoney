/**
 * useInFlowCancel — shared 4-branch state machine for the in-flow Cancel UX
 * across send / withdraw / paylink-create.
 *
 * Owns the synchronous-before-async ordering invariant that Codex round-3
 * caught when the same logic was duplicated across three call sites:
 *   1. Synchronously transition step → "cleaning-up" via `onCleaningUp(ids)`.
 *   2. Synchronously emit the phased terminal-state event so the dedupe in
 *      `provingProgress.emitTerminalState` registers `phase: "pre-submit"`
 *      BEFORE the wallet's outer-catch fires its own unphased
 *      `cancelled-local` emit (which loses the dedupe race).
 *   3. Schedule the async `TxLifecycleService.cancelPreSubmitByQueueId`
 *      writeback. Failure routes to `onWritebackFailed`; success is a
 *      silent settle (the storage layer's listeners surface the terminal).
 *
 * The hook also owns a synchronous double-tap latch + ownership token in
 * one ref — `cancelAttemptRef`. `wallet.requestLocalCancel` does NOT clear
 * `ctx.state` after firing `abortController.abort()` (`ObsidionWallet.
 * requestLocalCancel` returns synchronously without touching state), so a
 * same-tick second call would observe the same active context, fire abort
 * again, and return 'aborted-local' again. Without the latch, that would
 * schedule a duplicate writeback. The ref is also a per-attempt OWNER:
 * each successful aborted-local entry mints a fresh `Symbol`. The cancel
 * .catch captures its attempt's token at dispatch time and gates the
 * stale-completion path on identity match — a boolean "is the latch
 * held?" check is insufficient because a follow-up cancel re-acquires
 * the boolean before the older writeback rejects, defeating the gate.
 * The token is cleared on writeback failure (auto-clear, before the
 * failure callback fires) and via `resetCancelLatch` (consumer wires
 * this into its cleaning-up release effect).
 *
 * `retryWriteback` is gated by a `writebackFailedIdsRef` that stores the
 * (queueId, operationId) of the LAST failed writeback. The retry call uses
 * ONLY those stored ids — it does NOT consult `getIds()` at retry time.
 * This protects against a multi-row contamination class where:
 *   1. User cancels row A → A's writeback fails late.
 *   2. User starts row B before A's failure callback fires (or the
 *      consumer's `getIds()` ref has rotated to B's ids by retry time).
 *   3. A stray retry would otherwise read B's ids from `getIds()` and
 *      write CANCELLED to a still-live row B.
 * The keyed ref also doubles as the "is there anything to retry?" gate:
 * `null` means no pending failed writeback, so retry is a silent no-op.
 *
 * Per-flow variations (kind literal, ids accessor, step setter, error
 * setter, too-late Alert copy, walletMissing reset) are configurable
 * inputs. The wrappers in each consumer keep the rendering-layer guards
 * (`step !== "sending"`, `interactiveDismissDisabled`, ids-presence
 * checks specific to that flow) — the hook only owns the cancel state
 * machine itself.
 */

import { useCallback, useEffect, useRef } from "react"
import { TxLifecycleService } from "@obsidion/front-core"
import type { ObsidionWallet } from "@obsidion/sdk"
import { provingProgress, type OriginalFlowKind } from "@obsidion/proving-progress"

export interface InFlightCancelIds {
  queueId: string
  operationId: string
}

export interface UseInFlowCancelInputs {
  /**
   * The wallet handle. When undefined (cold launch / pre-PXE-init), `cancel()`
   * fires `onWalletMissing?.()` and returns. The Pick is narrow on purpose —
   * the hook only needs `requestLocalCancel`.
   */
  wallet: Pick<ObsidionWallet, "requestLocalCancel"> | undefined
  /**
   * The originating flow's kind. Used as the `kind` field on the phased
   * terminal-state emit — must match the kind the wallet's outer-catch will
   * use for its own unphased emit so the dedupe key matches.
   */
  kind: OriginalFlowKind
  /**
   * Synchronous read of the in-flight (queueId, operationId) — typically
   * pulled from a per-flow `useRef` set when `submit()`/`handleConfirmSend`
   * minted the ids. Returns `null` when no in-flight context exists (the
   * pre-context window during `startTrackingTx` await — see U2 plan note).
   * The hook calls `wallet.requestLocalCancel` UNCONDITIONALLY regardless
   * of the result; the ids only gate the emit + writeback.
   */
  getIds: () => InFlightCancelIds | null
  /**
   * Sync callback the hook fires AFTER `requestLocalCancel` returns
   * `'aborted-local'` and BEFORE the phased emit. Consumers wire their
   * per-flow sync dismiss to the input/confirm/success step here:
   *   (a) `setStep(<input-step>)` — return the user to the originating
   *       screen immediately so the loading state disappears on tap;
   *   (b) clear visible `errorMessage` / inline error state;
   *   (c) preserve user input fields (recipient, amount) so a re-tap
   *       works without re-entry.
   * Receives the captured ids if present, or `null` for the pre-context
   * window (consumer can decide whether to show a different message — usually no).
   * The hook subscribes to `operation-context-change` internally to
   * auto-reset the latch and fire optional `onAbortDrained` for refs
   * that must persist until BB drain.
   */
  onCleaningUp: (ids: InFlightCancelIds | null) => void
  /**
   * Sync callback for the `'too-late'` branch (the wallet is already inside
   * `aztecNode.sendTx`/`persistPendingRecord`). Wires each flow's
   * `Alert.alert("…sent","view in Activity")` + reset-to-home. Optional
   * because some flows may want to no-op here.
   */
  onTooLate?: (ids: InFlightCancelIds | null) => void
  /**
   * Async callback fired in the `cancelPreSubmitByQueueId.catch` branch.
   * The hook resets `cancelLatchRef` to false BEFORE invoking this so the
   * consumer's `setStep("failed")` (or equivalent) can re-render without a
   * stale latched state. Wires each flow's failure-state transition.
   */
  onWritebackFailed: (error: unknown, ids: InFlightCancelIds) => void
  /**
   * Optional async callback fired in the `cancelPreSubmitByQueueId.then`
   * branch — primarily for `retryWriteback`. The hook fires the phased
   * emit FIRST, then invokes this callback. Most consumers can ignore it;
   * usePaymentFlow uses it to drive the synchronous ref cleanup +
   * `setFlowStep("amount")` transition after a successful retry-cancel.
   */
  onWritebackSucceeded?: (ids: InFlightCancelIds) => void
  /**
   * Optional async callback fired when the BB-native prove has finished
   * draining the aborted proof — i.e., when `provingProgress` emits
   * `operation-context-change` with `context: undefined` while a cancel
   * is in flight on this hook instance. Consumers wire their per-flow
   * "clear in-flight refs" logic here (refs that must outlive the sync
   * dismiss because post-await SDK closures still read them).
   *
   * Firing contract:
   *   - Fires exactly once per acquired-then-drained cancel attempt.
   *   - Does NOT fire on normal-tx-completion drains where no cancel was
   *     issued (gated internally on `drainPendingRef !== null`).
   *   - May fire synchronously inside `cancel()` for the immediate-clear
   *     race (`getCurrentOperationContext() === undefined` at the post-
   *     `onCleaningUp` check), OR asynchronously when the event arrives.
   *
   * `ids` null semantics: `ids` may be `null` if the cancel fired in
   * the pre-context window (before `withProvingScope` registered an
   * operation context — e.g., during `startTrackingTx` await). Consumers
   * MUST branch on null before dereferencing — null means no queueId /
   * operationId was captured for this cancel, so storage lookups or
   * writebacks keyed by id are not available. For typical consumers
   * that only clear local refs in `onAbortDrained`, receiving null is
   * harmless.
   *
   * Idempotency: if the consumer also clears the same refs in
   * `onWritebackSucceeded` (the retry-success path), `onAbortDrained`
   * may fire with the same ids after the refs are already null. The
   * consumer body should be idempotent (ref-clear naturally is).
   */
  onAbortDrained?: (ids: InFlightCancelIds | null) => void
  /**
   * Optional sync callback for the `wallet === undefined` branch. Wires
   * each flow's legacy reset behavior. If omitted, the hook silently no-ops.
   */
  onWalletMissing?: () => void
}

export interface UseInFlowCancelResult {
  /**
   * The user-tap entry point. Runs the full 4-branch state machine on
   * `wallet.requestLocalCancel()`. Synchronous-before-async ordering is
   * enforced internally.
   */
  cancel: () => void
  /**
   * Re-runs only the async `cancelPreSubmitByQueueId(queueId)` call — no
   * `requestLocalCancel`. On success, fires the phased emit + invokes
   * `onWritebackSucceeded`. On failure, invokes `onWritebackFailed`.
   * Used by usePaymentFlow's "Retry cancel" CTA.
   */
  retryWriteback: () => void
  /**
   * Releases the synchronous double-tap latch AND the drain-pending
   * sentinel. The hook also auto-releases both refs on
   * `operation-context-change` → undefined (BB drain), so consumers
   * using the standard immediate-dismiss pattern do NOT need to call
   * this — `onAbortDrained` covers the common case. Retained as an
   * escape hatch for consumers that manage their own ref lifecycle
   * outside the standard pattern (e.g., `ClaimPaylinkNative`'s legacy
   * handleBack which clears refs synchronously). Calling this skips
   * firing `onAbortDrained` (manual reset is "I no longer want the
   * drain callback"). Idempotent.
   */
  resetCancelLatch: () => void
}

export function useInFlowCancel({
  wallet,
  kind,
  getIds,
  onCleaningUp,
  onTooLate,
  onWritebackFailed,
  onWritebackSucceeded,
  onAbortDrained,
  onWalletMissing,
}: UseInFlowCancelInputs): UseInFlowCancelResult {
  // Doubles as the synchronous double-tap latch (non-null = held) AND a
  // per-attempt ownership token. Each aborted-local entry mints a fresh
  // Symbol; cancel.catch captures it at dispatch time and gates stale-
  // completion on identity match. A boolean would be insufficient — a
  // follow-up cancel re-acquires the latch before the older writeback
  // rejects, so a pure "is held?" check would let the stale .catch pass.
  const cancelAttemptRef = useRef<symbol | null>(null)
  // "BB drain still expected" sentinel — distinct from the double-tap
  // latch (Codex round-1+2). Set on 'aborted-local' to a wrapper object
  // `{ ids }`. The wrapper distinguishes "no drain pending" (ref is
  // null) from "drain pending with null ids" (ref is `{ ids: null }`).
  // Survives writeback failure (the .catch only clears cancelAttemptRef,
  // not this ref), so the eventual drain still fires onAbortDrained
  // and releases the latch for the next cancel. Cleared by
  // flushAbortDrainedIfPending() or resetCancelLatch().
  const drainPendingRef = useRef<{ ids: InFlightCancelIds | null } | null>(null)
  // Stores the (queueId, operationId) of the LAST failed writeback so
  // `retryWriteback` can re-issue against the same row even if the
  // consumer's `getIds()` ref has rotated to a different in-flight row.
  // `null` means no pending failed writeback (retry is a no-op).
  const writebackFailedIdsRef = useRef<InFlightCancelIds | null>(null)
  // Latest-callback ref pattern: the auto-drain subscription has empty
  // deps (subscribes once on mount), but the consumer's `onAbortDrained`
  // callback may change identity across renders. Store the latest via
  // ref so the captured handler always invokes the current callback
  // without resubscribing to provingProgress on every render.
  //
  // Round-2 SHOULD-FIX (Codex): assign during render rather than in a
  // passive effect. A passive `useEffect` leaves a window between commit
  // and effect flush where an externally-triggered
  // `operation-context-change` (the EventEmitter is decoupled from
  // React's render cycle) would invoke the stale callback captured on
  // the previous render. Render-body assignment closes that window —
  // ref is up-to-date by the time the new tree is mounted, and React
  // tolerates ref mutation in render (refs are not reactive).
  const onAbortDrainedRef = useRef(onAbortDrained)
  onAbortDrainedRef.current = onAbortDrained

  // Single source of truth for drain completion. Called by the
  // auto-drain subscription handler AND inline inside cancel() for the
  // immediate-clear race. Gated on `drainPendingRef !== null` so it's
  // a no-op when called without a pending drain (e.g., subscription
  // fires on normal-tx-completion). Always reads live refs; safe to
  // capture in stale closures.
  //
  // Refs are cleared BEFORE invoking the consumer callback so a throwing
  // onAbortDrained cannot poison subsequent cancels with a stuck latch.
  // The callback itself is wrapped in try/catch (mirrors onCleaningUp at
  // line 295) so an exception cannot propagate through the EventEmitter
  // synchronous emit chain or escape the React event handler when fired
  // from the inline immediate-clear path inside cancel().
  const flushAbortDrainedIfPending = useCallback(() => {
    const pending = drainPendingRef.current
    if (pending === null) return
    drainPendingRef.current = null
    cancelAttemptRef.current = null
    try {
      onAbortDrainedRef.current?.(pending.ids)
    } catch (err) {
      console.error(
        "[useInFlowCancel] onAbortDrained threw — refs already cleared, suppressing",
        err,
      )
    }
  }, [])

  // Auto-drain subscription. Subscribes once on mount; handler delegates
  // to the helper (which guards on drainPendingRef). The double gate
  // (event-shape check + drain-pending check) keeps the helper callable
  // from any path without firing the consumer callback on irrelevant
  // events (normal-tx-completion clears, registerOperationContext events
  // with a non-undefined context, etc.).
  useEffect(() => {
    const handler = (ev: { context: unknown }) => {
      if (ev.context !== undefined) return
      flushAbortDrainedIfPending()
    }
    provingProgress.on("operation-context-change", handler)
    return () => {
      provingProgress.off("operation-context-change", handler)
    }
  }, [flushAbortDrainedIfPending])

  const cancel = useCallback(() => {
    if (!wallet) {
      onWalletMissing?.()
      return
    }
    const ids = getIds()
    const result = wallet.requestLocalCancel()

    if (result.phase === "aborted-local") {
      // Double-tap latch (synchronous, in-tick). The wallet doesn't clear
      // ctx.state after abort, so a same-tick second call returns
      // 'aborted-local' again. Without this guard, both calls would schedule
      // writebacks for the same queueId.
      if (cancelAttemptRef.current !== null) return
      // Mint a fresh ownership token for THIS cancel attempt. The cancel
      // .catch captures it via closure and gates stale completion on
      // identity match — see the .catch body for the rationale.
      const attemptToken = Symbol("cancel-attempt")
      cancelAttemptRef.current = attemptToken
      // Wrapper sentinel: `{ ids }` distinguishes "drain pending" from
      // "no drain pending"; even when ids is null (pre-context window),
      // wrapping in `{ ids: null }` keeps the gate truthy so the
      // eventual drain releases the latch.
      drainPendingRef.current = { ids }

      // STEP 1 — sync (consumer transitions step to input/confirm/success).
      // Wrap in a try so a throwing setter does NOT strand an aborted prove
      // without the phased emit + writeback. The wallet's abort already
      // fired at requestLocalCancel(); skipping the rest would leave the
      // row in pre-submit state forever.
      try {
        onCleaningUp(ids)
      } catch (err) {
        console.error(
          "[useInFlowCancel] onCleaningUp threw — proceeding with emit + writeback",
          err,
        )
      }

      // Immediate-clear race: the wallet's withProvingScope may have
      // already cleared the operation context by the time we got here
      // (e.g., the prove drained inline during requestLocalCancel's
      // call). The subscription handler only fires on the next
      // `operation-context-change` emit; if the context is already
      // undefined, no further emit will arrive. Drive the helper
      // synchronously to release the latch + fire onAbortDrained.
      // Placement is BEFORE the null-ids early return so this
      // catches both null and non-null id paths.
      if (provingProgress.getCurrentOperationContext() === undefined) {
        flushAbortDrainedIfPending()
      }

      // No queueId → skip emit + writeback. The wallet's outer-catch will
      // still emit `cancelled-local` once the prove rejects (or never, if
      // there was no active prove — pre-context window). The drain-pending
      // sentinel above ensures the eventual drain (via subscription)
      // releases the latch even on this path.
      if (ids === null) return

      // STEP 2 — sync (phased terminal-state emit beats the wallet's
      // outer-catch unphased emit into the dedupe map).
      provingProgress.emitTerminalState({
        state: "cancelled-local",
        kind,
        operationId: ids.operationId,
        phase: "pre-submit",
      })

      // STEP 3 — async (storage writeback). Don't pre-clear
      // `writebackFailedIdsRef` here: if a prior cancel for a different
      // row failed and is still recoverable, that capability stays alive
      // until either a retry succeeds (clears) or another cancel fails
      // (overwrites). The .catch below sets it on this row's failure.
      void TxLifecycleService.getInstance()
        .cancelPreSubmitByQueueId(ids.queueId)
        .catch((err) => {
          // Token-based stale-owner gate. The .catch only proceeds if
          // THIS attempt still owns the latch — i.e. no follow-up cancel
          // has minted a new token AND no `resetCancelLatch()` has cleared
          // it. A boolean "is the latch held?" check would be insufficient
          // because a follow-up cancel re-acquires the latch in its own
          // STEP 1 before this older writeback rejects, leaving the
          // boolean true even though A is stale.
          //
          // Stale outcomes:
          //   - cancelAttemptRef.current === null     → consumer released
          //     (manual resetCancelLatch OR immediate-clear flush).
          //   - cancelAttemptRef.current === otherSym → newer cancel acquired.
          //   - cancelAttemptRef.current === attemptToken → still ours; proceed.
          //
          // When stale, skip both the ref update and the consumer callback:
          // firing `onWritebackFailed(err, ids)` would clobber the newer
          // row's visible error message; setting `writebackFailedIdsRef =
          // ids` would erase the newer row's recoverability. The storage
          // write was attempted; whatever shape `cancelPreSubmitByQueueId`
          // left A's row in is an accepted limitation of single-failed-
          // row tracking. Log the suppression so the post-cancel
          // immediate-clear race (BB drained before writeback rejected;
          // see R4 of the immediate-cancel-dismiss plan) doesn't go
          // entirely silent — production telemetry will surface the
          // queueId so the synth row can be inspected if it surfaces in
          // the activity feed as stuck pre-submit.
          if (cancelAttemptRef.current !== attemptToken) {
            console.warn(
              "[useInFlowCancel] cancelPreSubmitByQueueId rejected after stale-owner gate; suppression intentional, row may be stranded:",
              { queueId: ids.queueId, operationId: ids.operationId, err },
            )
            return
          }

          // Normal path: this attempt still owns the latch. Clear the
          // token (auto-release) BEFORE invoking the consumer callback so
          // a follow-up cancel can re-acquire it. If the consumer
          // transitions to a failed-cancel modal that doesn't run the
          // cleaning-up release effect, this auto-release is the only way
          // the latch ever clears.
          cancelAttemptRef.current = null
          writebackFailedIdsRef.current = ids
          onWritebackFailed(err, ids)
        })
      return
    }

    if (result.phase === "too-late") {
      onTooLate?.(ids)
      return
    }

    // 'no-active-prove' / 'suspended-no-op' → defensive no-op.
  }, [
    wallet,
    kind,
    getIds,
    onCleaningUp,
    onTooLate,
    onWritebackFailed,
    onWalletMissing,
    flushAbortDrainedIfPending,
  ])

  const retryWriteback = useCallback(() => {
    // Use the FAILED row's ids — never `getIds()` — so a stale invocation
    // from a stale UI cannot redirect the retry to a different in-flight
    // row. Null = no failed writeback to retry (silent no-op).
    const failedIds = writebackFailedIdsRef.current
    if (failedIds === null) return
    void TxLifecycleService.getInstance()
      .cancelPreSubmitByQueueId(failedIds.queueId)
      .then(() => {
        // Identity-gate the ENTIRE .then body — ref clear, phased emit,
        // and consumer callback. Between this retry's dispatch and
        // resolution, a newer cancel may have failed and claimed the
        // ref. If we fired `onWritebackSucceeded` for the OLD row, the
        // consumer's `setFlowStep("cleaning-up")` would clobber the
        // user's visible NEWER failed-cancel state. The storage write
        // for `failedIds.queueId` still happened — that's the durable
        // outcome — but the in-flight UI is owned by the newer row, so
        // we don't perturb it from a stale completion.
        //
        // The skipped emit is also fine on its own merits: the original
        // cancel's STEP 2 already fired the phased emit for `failedIds`
        // and `provingProgress.emitTerminalState` dedupes by
        // (state, kind, operationId), so the retry's emit was always
        // redundant in the success path.
        if (writebackFailedIdsRef.current !== failedIds) return
        writebackFailedIdsRef.current = null
        provingProgress.emitTerminalState({
          state: "cancelled-local",
          kind,
          operationId: failedIds.operationId,
          phase: "pre-submit",
        })
        onWritebackSucceeded?.(failedIds)
      })
      .catch((err) => {
        // Same identity gate on the .catch body: a stale retry's failure
        // must not overwrite the newer row's failed-state OR notify the
        // consumer about the OLD row (which would clobber the newer
        // failed-cancel UI with the OLD row's error message). The newer
        // row's failure-state already owns the UI; A's row remains in
        // pre-submit storage, an accepted limitation of single-failed-
        // row tracking.
        if (writebackFailedIdsRef.current !== failedIds) return
        writebackFailedIdsRef.current = failedIds
        onWritebackFailed(err, failedIds)
      })
  }, [kind, onWritebackFailed, onWritebackSucceeded])

  const resetCancelLatch = useCallback(() => {
    // Clearing the token releases ownership AND invalidates any in-
    // flight attempt's late .catch (it will see `current !== captured`
    // and skip). This is what makes the consumer's release effect
    // reliable as the "user moved on" signal.
    // Also clear the drain-pending sentinel so a subsequent BB drain
    // does NOT fire onAbortDrained for this attempt — manual reset is
    // semantically "I no longer want the drain callback." Calling
    // flushAbortDrainedIfPending() here would fire the callback; we
    // skip it deliberately.
    cancelAttemptRef.current = null
    drainPendingRef.current = null
  }, [])

  return { cancel, retryWriteback, resetCancelLatch }
}
