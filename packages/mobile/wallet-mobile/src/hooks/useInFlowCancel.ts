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

import { useCallback, useRef } from "react"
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
   * `'aborted-local'` and BEFORE the phased emit. Wires each flow's
   * `setStep("cleaning-up")`. Receives the captured ids if present, or
   * `null` for the pre-context window (consumer can decide whether to
   * show a different message in that case — usually no).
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
   * usePaymentFlow uses it to drive `setFlowStep("cleaning-up")` after a
   * successful retry.
   */
  onWritebackSucceeded?: (ids: InFlightCancelIds) => void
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
   * Releases the synchronous double-tap latch so a fresh cancel attempt
   * can re-acquire it. Consumers MUST wire this into their cleaning-up
   * release effect — without it, the latch persists across the user
   * returning to amount step and the next cancel is suppressed. Idempotent.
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
  onWalletMissing,
}: UseInFlowCancelInputs): UseInFlowCancelResult {
  // Doubles as the synchronous double-tap latch (non-null = held) AND a
  // per-attempt ownership token. Each aborted-local entry mints a fresh
  // Symbol; cancel.catch captures it at dispatch time and gates stale-
  // completion on identity match. A boolean would be insufficient — a
  // follow-up cancel re-acquires the latch before the older writeback
  // rejects, so a pure "is held?" check would let the stale .catch pass.
  const cancelAttemptRef = useRef<symbol | null>(null)
  // Stores the (queueId, operationId) of the LAST failed writeback so
  // `retryWriteback` can re-issue against the same row even if the
  // consumer's `getIds()` ref has rotated to a different in-flight row.
  // `null` means no pending failed writeback (retry is a no-op).
  const writebackFailedIdsRef = useRef<InFlightCancelIds | null>(null)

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

      // STEP 1 — sync (consumer transitions step to "cleaning-up"). Wrap
      // in a try so a throwing setter does NOT strand an aborted prove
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

      // No queueId → skip emit + writeback. The wallet's outer-catch will
      // still emit `cancelled-local` once the prove rejects (or never, if
      // there was no active prove — pre-context window).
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
          //   - cancelAttemptRef.current === null     → consumer released.
          //   - cancelAttemptRef.current === otherSym → newer cancel acquired.
          //   - cancelAttemptRef.current === attemptToken → still ours; proceed.
          //
          // When stale, skip both the ref update and the consumer callback:
          // firing `onWritebackFailed(err, ids)` would clobber the newer
          // row's visible error message; setting `writebackFailedIdsRef =
          // ids` would erase the newer row's recoverability. The storage
          // write was attempted; whatever shape `cancelPreSubmitByQueueId`
          // left A's row in is an accepted limitation of single-failed-
          // row tracking.
          if (cancelAttemptRef.current !== attemptToken) return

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
    cancelAttemptRef.current = null
  }, [])

  return { cancel, retryWriteback, resetCancelLatch }
}
