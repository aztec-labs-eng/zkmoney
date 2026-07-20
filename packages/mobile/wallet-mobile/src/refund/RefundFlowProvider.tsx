/**
 * RefundFlowProvider — the single wallet-mobile host for a creator-side
 * paylink refund triggered from any tx-detail sheet (Activity / Home /
 * Payments). It owns:
 *
 *   - the refund UI state (`step` / `provingStage` / `provingElapsed`),
 *   - the operationId-scoped `@obsidion/proving-progress` subscription that
 *     drives the progress label + Mining→success handoff,
 *   - the `useInFlowCancel({ kind: "paylink-refund" })` cancel leg, and
 *   - the failure `Alert` glue.
 *
 * The platform-free decode / grace / lifecycle / dispatch lives in
 * front-core's `useRefundPaylink`; this provider supplies the cancel
 * predicate + the minted-ids sink and turns the structured result into UI.
 *
 * The native progress overlay is NOT rendered here — per-tab overlays
 * read `useRefundFlow()` and render `NativeSendFundsLinkView`. This keeps the
 * single shared state at the root without an unprecedented root-hosted native
 * modal.
 *
 * Single-instance: the provider is mounted once in `app/_layout.tsx`. A
 * module-level mount guard reports a double-mount (Strict-Mode / hot-reload)
 * so the process-wide in-flight guard inside `useRefundPaylink` isn't split.
 */

import React, { useCallback, useEffect, useRef, useState } from "react"
import { Alert } from "react-native"
import { useRefundPaylink, useAztecContext, useAccountContext } from "@obsidion/front-core"
import { ProvingStage, provingProgress, type StageSnapshot } from "@obsidion/proving-progress"
import { useInFlowCancel } from "../hooks/useInFlowCancel"
import {
  RefundFlowContext,
  type RefundStep,
  type RefundFlowValue,
  type StartRefundOptions,
} from "./useRefundFlow"
import { logger } from "@obsidion/front-core"

interface RefundIds {
  queueId: string
  operationId: string
}

// Module-level single-instance guard. The provider is meant to mount exactly
// once at the root; a second concurrent mount (a stray nested provider, not a
// Strict-Mode remount of the same element) would split the process-wide
// in-flight guard. Pinned to `globalThis` so Metro hot-reload re-evaluation
// doesn't reset the count and mask a real double-mount.
const MOUNT_KEY = "__obsidionRefundFlowMounts" as const
interface GlobalWithMounts {
  [MOUNT_KEY]?: number
}
const globalMounts = globalThis as unknown as GlobalWithMounts

export function RefundFlowProvider({ children }: { children: React.ReactNode }) {
  // Track live mounts; warn (don't throw) on overlap so a hot-reload swap
  // window doesn't crash the app. Unmount decrements.
  useEffect(() => {
    const next = (globalMounts[MOUNT_KEY] ?? 0) + 1
    globalMounts[MOUNT_KEY] = next
    if (next > 1) {
      logger.warn(
        "[RefundFlow] RefundFlowProvider mounted more than once — the in-flight " +
          "guard must not be split; mount it a single time at the root.",
      )
    }
    return () => {
      globalMounts[MOUNT_KEY] = Math.max(0, (globalMounts[MOUNT_KEY] ?? 1) - 1)
    }
  }, [])

  const { obsidionWallet } = useAztecContext()
  const { obsidionAccount } = useAccountContext()
  const { startRefund: runRefund } = useRefundPaylink()

  const [step, setStep] = useState<RefundStep>("idle")
  const [provingStage, setProvingStage] = useState("")
  const [provingElapsed, setProvingElapsed] = useState(0)
  // Amount shown on the confirm sheet; "" when idle. The claimURL is stashed
  // alongside it so `confirmRefund` can run the dispatch without re-plumbing.
  const [refundAmount, setRefundAmount] = useState("")
  const pendingRefundRef = useRef<{
    claimURL: string
    amount: string
    onConfirmed?: () => void
  } | null>(null)

  // Active refund's minted ids — read synchronously by the proving gate and
  // the cancel `getIds`. Set by `onIdsMinted` BEFORE dispatch so no proving
  // event is honored before the ids exist.
  const refundIdsRef = useRef<RefundIds | null>(null)
  // Synchronous predicate read by `useRefundPaylink`'s SDK-layer `isCancelled`
  // gate. A Cancel tap flips this before the gate is next consulted.
  const refundCancelRequestedRef = useRef<boolean>(false)
  // Guards the success/dismiss path against an account switch landing
  // mid-prove — captured at refund start, compared before acting on success.
  const refundAccountRef = useRef<string | null>(null)
  // Set true once `requestCancel` routed a post-dispatch cancel to the hook;
  // the hook itself owns the too-late branch. Used by the stuck-cleanup path.
  const refundAwaitingPreDispatchAbortRef = useRef<boolean>(false)
  // Synchronous in-flight latch, set the instant `startRefund` is entered —
  // BEFORE the async row-resolve + `onIdsMinted`. `refundIdsRef` is null during
  // that window, so without this a rapid re-entry would mint a second lifecycle
  // queue row before the front-core secret guard catches the duplicate.
  const refundActiveRef = useRef<boolean>(false)
  const confirmOpenTokenRef = useRef(0)

  const provingTimerRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const provingStartRef = useRef<number>(0)

  const clearRefundRefs = useCallback(() => {
    confirmOpenTokenRef.current += 1
    refundIdsRef.current = null
    refundCancelRequestedRef.current = false
    refundAwaitingPreDispatchAbortRef.current = false
    refundAccountRef.current = null
    refundActiveRef.current = false
    pendingRefundRef.current = null
  }, [])

  const stopTimer = useCallback(() => {
    if (provingTimerRef.current) {
      clearInterval(provingTimerRef.current)
      provingTimerRef.current = null
    }
  }, [])

  // Render a per-op snapshot into the visible stage label + elapsed timer.
  // Reading the snapshot map (rather than re-deriving from the latest raw
  // event) means a late mount / re-render still paints the live timeline,
  // and only the active op's snapshot is consulted.
  const applySnapshot = useCallback((snap: StageSnapshot | null) => {
    if (snap === null || snap.stage === null) return
    setProvingStage(snap.stage)
    if (provingTimerRef.current === null) {
      provingStartRef.current = Date.now()
      setProvingElapsed(0)
      provingTimerRef.current = setInterval(() => {
        setProvingElapsed(Math.floor((Date.now() - provingStartRef.current) / 1000))
      }, 1000)
    }
  }, [])

  // Dismiss back to idle: stop the timer + clear the progress state + the
  // confirm-sheet amount.
  const dismissToIdle = useCallback(() => {
    confirmOpenTokenRef.current += 1
    stopTimer()
    setStep("idle")
    setProvingStage("")
    setProvingElapsed(0)
    setRefundAmount("")
  }, [stopTimer])

  const inFlowCancelRefund = useInFlowCancel({
    wallet: obsidionWallet ?? undefined,
    kind: "paylink-refund",
    getIds: useCallback(() => refundIdsRef.current, []),
    onCleaningUp: useCallback(() => {
      // `aborted-local` wallet path. The hook fired the phased emit; we
      // dismiss the modal back to idle. The SDK pre-dispatch terminalize
      // path uses `onPreDispatchAbortTerminalized` instead.
      refundAwaitingPreDispatchAbortRef.current = false
      dismissToIdle()
    }, [dismissToIdle]),
    onAbortDrained: useCallback(() => {
      // BB-drain ref cleanup. Skip when the SDK pre-dispatch path owns
      // cleanup (it clears via `onPreDispatchAbortTerminalized`).
      if (refundAwaitingPreDispatchAbortRef.current) return
      clearRefundRefs()
    }, [clearRefundRefs]),
    onTooLate: useCallback(() => {
      // Cancel raced the submit: the refund tx is already in flight. Clear
      // refs (the await-abort flag would otherwise stay armed), surface in
      // Activity, dismiss.
      clearRefundRefs()
      Alert.alert("Refund submitted", "Refund already submitted — view it in Activity")
      dismissToIdle()
    }, [clearRefundRefs, dismissToIdle]),
    onWritebackFailed: useCallback((err: unknown) => {
      logger.warn("[RefundFlow] refund cancelPreSubmitByQueueId failed:", err)
    }, []),
    onWalletMissing: useCallback(() => {
      dismissToIdle()
      Alert.alert("Wallet not initialized", "Please try again")
    }, [dismissToIdle]),
  })

  // operationId-scoped proving subscription. EVERY stage update AND the
  // Mining→success handoff are gated on the active refund's operationId, so a
  // concurrent send / claim / create prove cannot repaint the refund modal.
  // `emitReset` is global (no operationId); ignore it — re-reading our own
  // snapshot keeps the refund's progress visible rather than blanking.
  useEffect(() => {
    const handleStage = (ev: { operationId?: string }) => {
      const active = refundIdsRef.current
      if (active === null || ev.operationId !== active.operationId) return
      applySnapshot(provingProgress.getCurrentStageSnapshot(active.operationId))
    }

    const handleStageStart = (ev: { operationId?: string; stage?: string }) => {
      handleStage(ev)
      const active = refundIdsRef.current
      if (
        ev.stage === ProvingStage.Mining &&
        active !== null &&
        ev.operationId === active.operationId &&
        !refundCancelRequestedRef.current
      ) {
        // Mining started → refund tx is in flight; dismiss the proving modal
        // and let the activity feed track the rest (mirrors the claim flow's
        // Mining→close handoff). The dispatch keeps running behind the scenes;
        // its refs are cleared when it resolves. Guard against an account
        // switch landing mid-prove: the front-core hook already wrote refund
        // state to the captured account, so here we just refuse to flip UI on
        // a stale wallet.
        const accountNow = obsidionAccount?.getAddress().toString() ?? null
        if (refundAccountRef.current !== null && refundAccountRef.current !== accountNow) {
          return
        }
        dismissToIdle()
      }
    }

    provingProgress.on("stage-start", handleStageStart)
    provingProgress.on("stage-complete", handleStage)

    return () => {
      provingProgress.off("stage-start", handleStageStart)
      provingProgress.off("stage-complete", handleStage)
    }
  }, [applySnapshot, obsidionAccount, dismissToIdle])

  useEffect(() => () => stopTimer(), [stopTimer])

  // Stash the refund and open confirm on the next frame, after the tap settles.
  // No dispatch happens here — that waits for `confirmRefund`.
  const startRefund = useCallback(
    (claimURL: string, amount: string, options?: StartRefundOptions) => {
      if (
        refundActiveRef.current ||
        refundIdsRef.current !== null ||
        refundCancelRequestedRef.current
      ) {
        return
      }
      const token = confirmOpenTokenRef.current + 1
      confirmOpenTokenRef.current = token
      pendingRefundRef.current = { claimURL, amount, onConfirmed: options?.onConfirmed }
      setRefundAmount(amount)
      requestAnimationFrame(() => {
        if (confirmOpenTokenRef.current !== token || pendingRefundRef.current === null) return
        setStep("confirm")
      })
    },
    [],
  )

  // Dismiss the confirm sheet without refunding.
  const cancelConfirm = useCallback(() => {
    pendingRefundRef.current = null
    dismissToIdle()
  }, [dismissToIdle])

  // Confirm the stashed refund → run the SDK dispatch + show progress. The
  // in-flight guard lives here (the actual dispatch), not on the confirm-open.
  const confirmRefund = useCallback(() => {
    const pending = pendingRefundRef.current
    if (pending === null) return
    // In-flight guard (synchronous): a second confirm while one refund is
    // active is rejected here so the process-wide guard in `useRefundPaylink`
    // isn't even reached for the duplicate. `refundActiveRef` closes the
    // window before `onIdsMinted` populates `refundIdsRef`.
    if (
      refundActiveRef.current ||
      refundIdsRef.current !== null ||
      refundCancelRequestedRef.current
    ) {
      return
    }
    confirmOpenTokenRef.current += 1
    refundActiveRef.current = true
    const { claimURL, onConfirmed } = pending
    onConfirmed?.()

    refundCancelRequestedRef.current = false
    refundAwaitingPreDispatchAbortRef.current = false
    refundAccountRef.current = obsidionAccount?.getAddress().toString() ?? null
    setProvingStage("")
    setProvingElapsed(0)
    setStep("refunding")

    void (async () => {
      try {
        const result = await runRefund(claimURL, {
          isCancelled: () => refundCancelRequestedRef.current,
          onPreDispatchAbortTerminalized: () => {
            clearRefundRefs()
            dismissToIdle()
          },
          onIdsMinted: (ids) => {
            refundIdsRef.current = ids
          },
        })

        if (result.success) {
          // The hook awaited `markTransactionAsRefunded` before resolving, so
          // storage already reflects the refund. The Mining handoff usually
          // dismissed the modal already; this covers a missed Mining event.
          clearRefundRefs()
          dismissToIdle()
          return
        }

        // A cancel — whether still flagged, or already terminalized by the
        // hook's pre-dispatch abort (which clears the flag and returns
        // "AbortError") — has no failure to report; dismiss silently. Any
        // genuine failure surfaces the error (already-spent message included).
        if (refundCancelRequestedRef.current || result.error === "AbortError") {
          clearRefundRefs()
          dismissToIdle()
          return
        }
        Alert.alert("Refund failed", result.error ?? "Failed to refund paylink")
        clearRefundRefs()
        dismissToIdle()
      } catch (err) {
        Alert.alert("Refund failed", err instanceof Error ? err.message : "Unknown error")
        clearRefundRefs()
        dismissToIdle()
      }
    })()
  }, [runRefund, obsidionAccount, clearRefundRefs, dismissToIdle])

  const requestCancel = useCallback(() => {
    if (step !== "refunding") return
    if (refundIdsRef.current !== null) {
      // Post-dispatch window — ids have landed; the hook owns the
      // pre-submit-vs-too-late branch. Disable once a tx hash resolves:
      // the hook's `requestLocalCancel` returns `too-late` after submit.
      refundCancelRequestedRef.current = true
      refundAwaitingPreDispatchAbortRef.current = true
      inFlowCancelRefund.cancel()
      return
    }
    // Pre-dispatch window — ids not yet minted. Flip the predicate so the
    // hook's pre-dispatch gate aborts before submit and terminalizes the row;
    // dismiss synchronously.
    refundCancelRequestedRef.current = true
    dismissToIdle()
  }, [step, inFlowCancelRefund, dismissToIdle])

  const value: RefundFlowValue = {
    step,
    provingStage,
    provingElapsed,
    refundAmount,
    startRefund,
    confirmRefund,
    cancelConfirm,
    requestCancel,
  }

  return <RefundFlowContext.Provider value={value}>{children}</RefundFlowContext.Provider>
}
