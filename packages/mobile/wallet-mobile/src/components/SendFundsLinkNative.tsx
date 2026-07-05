import React, { useState, useCallback, useEffect, useMemo, useRef } from "react"
import { StyleSheet, Share, Alert } from "react-native"
import * as Clipboard from "expo-clipboard"
import {
  NativeSendFundsLinkView,
  type NativeSendFundsLinkSuccessDetail,
} from "../../modules/native-ui"
import { ProvingStage, provingProgress } from "@obsidion/proving-progress"
import {
  TxLifecycleService,
  TransactionStorage,
  refundParamsFromRow,
  isPaylinkWithinGracePeriod,
  usePaylinkEmail,
  usePaylink,
  useAssetContext,
  useAztecContext,
} from "@obsidion/front-core"
import type { PaylinkTransaction } from "@obsidion/front-core"
import { nextOperationId, PaylinkActionEnum, QueueStatus, type PaylinkParams } from "@obsidion/sdk"
import { useCurrentWalletIdentity } from "../profile/useUserProfile"
import { useInFlowCancel } from "../hooks/useInFlowCancel"
import { PAYLINK_TEST_EXPIRY_SECONDS, FORCE_TEST_EXPIRY_OPTION } from "../config"
import { deeplinkPaylinkUrl } from "../utils/paylinkUrl"
import { type Deferred, fingerprint } from "../hooks/lazyStart"
import { routeConfirmDismiss, useLazyPrepare } from "../hooks/useLazyPrepare"

/**
 * Frozen create inputs captured from the native confirm-sheet event. The
 * single registered `useLazyPrepare` runner reads the latest draft from a ref
 * (it is invoked with only the gate), mirroring how SEND's `startSend` reads
 * `flowContact`/`enteredAmount`. The confirm sheet (`PaymentLinkConfirmSheet`)
 * is read-only, so the armed draft equals the confirmed draft by construction.
 */
interface PaylinkDraft {
  amount: string
  note: string
  expirationDays: number
  protectionEnabled: boolean
  validationType: string
  validationValue: string
}

function paylinkFingerprint(
  amount: string,
  expirationDays: number,
  protectionEnabled: boolean,
  validationType: string,
  validationValue: string,
): string {
  return fingerprint(
    amount,
    String(expirationDays),
    String(protectionEnabled),
    validationType,
    validationValue,
  )
}

// "amount" → "confirm" → "sending" → "success".
// "share" is the legacy step (no longer entered on the happy path; the
// underlying Swift case is kept as dead code for follow-up cleanup per plan
// docs/plans/2026-04-25-003-feat-mobile-paylink-create-redesign-plan.md).
// "intro" is preserved in the type union for backward compat with stored
// state shapes; the intro step itself was lifted out into
// `NativePaymentLinkIntroSheetView` (presented at the payments.tsx level)
// so this full-screen flow now opens directly at `amount`.
//
// Immediate-dismiss: on cancel,
// the hook's `onCleaningUp` synchronously returns the modal to `"amount"`
// with the user's input fields preserved; BB-drain ref cleanup runs
// out-of-band via the hook's auto-drain subscription + `onAbortDrained`.
//
// `"refunding"` is entered
// after "Cancel paylink" on the success sheet triggers a refund. Its
// dedicated Cancel button is wired to the second `useInFlowCancel` mount
// (`kind: "paylink-refund"`); cancel synchronously returns to `"success"`
// (URL/QR remain visible).
type SendLinkStep = "intro" | "amount" | "confirm" | "sending" | "success" | "share" | "refunding"

interface SendFundsLinkNativeProps {
  visible: boolean
  /** Current wallet tag (bare, no `@`) — becomes the "<tag>.zk.money" pay-to address shown in the create form. */
  userTag?: string
  onBack: () => void
  onDone: () => void
}

export function SendFundsLinkNative({
  visible,
  userTag,
  onBack,
  onDone,
}: SendFundsLinkNativeProps) {
  // First step shown is `amount`. The `intro` step previously hosted here
  // moved out into its own `NativePaymentLinkIntroSheetView` overlay on
  // the NewPayment page (presented at the payments.tsx level), so this
  // full-screen modal now opens straight into amount entry.
  const [linkStep, setLinkStep] = useState<SendLinkStep>("amount")
  const [linkAmount, setLinkAmount] = useState("")
  const [provingStage, setProvingStage] = useState("")
  const [provingElapsed, setProvingElapsed] = useState(0)
  // True while a native passkey/WebAuthn signing modal is up (bracketed by
  // `provingProgress.signing-start`/`signing-end`). The native proving sheet
  // freezes its "Cancel (Ns)" countdown while this is set, since the manual
  // signature is user-paced and shouldn't count against the estimate.
  const [signing, setSigning] = useState(false)
  const [paylinkUrl, setPaylinkUrl] = useState("")
  const [createdTimestamp, setCreatedTimestamp] = useState("")
  const [errorMessage, setErrorMessage] = useState("")
  const [successDetail, setSuccessDetail] = useState<NativeSendFundsLinkSuccessDetail | undefined>(
    undefined,
  )
  const provingStartRef = useRef<number>(0)
  const provingTimerRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const paylinkParamsRef = useRef<PaylinkParams | null>(null)
  const linkStepRef = useRef<SendLinkStep>("amount")
  // U3 cancel-refactor: capture the queueId + operationId minted at the top
  // of `handleSendTap` so a Back tap during "sending" can route the
  // `cancelPreSubmitByQueueId` writeback to the right synth row, and the
  // `cancelled-local` terminal-state emit carries the matching operationId.
  const paylinkIdsRef = useRef<{ queueId: string; operationId: string } | null>(null)
  // ─── Create single-flight refs (SEND-aligned, see usePaymentFlow) ────────
  //
  // `confirmInFlightRef`: synchronous double-tap boolean set as the runner's
  // FIRST statement (before any await). `confirmContextRef`: the queueId-context
  // holder set after `startTrackingTx`; doubles as the post-cancel drain guard
  // (held until a seam clears it). `confirmInFlightAttemptRef`: the per-attempt
  // Symbol token that drives `isCancelled` and the runner's resume-check.
  // `canStartEager = !(confirmInFlightRef.current || confirmContextRef.current
  // !== null)` — the boolean for double-tap, the context for drain protection.
  const confirmInFlightRef = useRef<boolean>(false)
  const confirmContextRef = useRef<{ queueId: string; operationId: string } | null>(null)
  const confirmInFlightAttemptRef = useRef<symbol | null>(null)
  // Latest create draft, read by the single registered runner (invoked with
  // only the gate). Set by `handleCreateLink` (before React flips `linkStep` to
  // "confirm", which the confirm-step effect observes to arm) and by
  // `handleSendTap` before the eager `resolveConfirm`.
  const pendingCreateDraftRef = useRef<PaylinkDraft | null>(null)
  // refund-flow analogs of the create-flow refs above.
  // `refundIdsRef` stores the {queueId, operationId} for the in-flight
  // refund attempt; `refundInFlightAttemptRef` is the per-attempt Symbol
  // guard for the pre-mint `startTrackingTx` await window;
  // `refundCancelRequestedRef` is the synchronous predicate read by the
  // refund hook's `isCancelled` callback; `refundAwaitingPreDispatchAbortRef`
  // guards the refund release effect against firing during the SDK pre-
  // dispatch abort window. SEPARATE from the create-flow refs so the two
  // cancel surfaces are independent (single-flight invariant is owned by
  // the wallet's `withProvingScope`, not by either ref set).
  const refundIdsRef = useRef<{ queueId: string; operationId: string } | null>(null)
  const refundInFlightAttemptRef = useRef<symbol | null>(null)
  const refundCancelRequestedRef = useRef<boolean>(false)
  const refundAwaitingPreDispatchAbortRef = useRef<boolean>(false)
  useEffect(() => {
    linkStepRef.current = linkStep
  }, [linkStep])

  const { obsidionWallet } = useAztecContext()
  const paylinkHook = usePaylinkEmail()
  const { createEmailPaylink, refundPayment, paylinkService } = paylinkHook
  const directHook = usePaylink()
  const { createDirectPaylink, refundPaylink: refundDirectPaylink } = directHook
  const { assets } = useAssetContext()
  const currentWalletIdentity = useCurrentWalletIdentity()
  const senderName = currentWalletIdentity.name
  const senderHandle = currentWalletIdentity.handle

  // ─── Lazy-start prepare (shared with SEND / WITHDRAW) ─────────────────────
  //
  // The speculative create (`runPaylinkCreate`) begins when the confirm-step
  // effect arms (React owns `linkStep`; it flips to "confirm" on the "Create
  // link" tap) — sync + sim + TEE finalize behind the SDK's `confirmGate`.
  // Confirm ("Create & Copy") resolves the gate; dismiss / TTL / input-change /
  // hide / unmount reject it while still `phase === "speculative"`. Single-flight:
  // one live gate at a time, keyed by input fingerprint. Because paylink's row is
  // born inside the SDK (`recordPreSubmitPaylinkRow`, signalled by
  // `onRowPersisted`) — later than SEND/WITHDRAW — the runner marks the
  // awaiting-gate window at `onRowPersisted` and clears it in a `finally`.
  const {
    registerRunPrepare,
    armPrepare,
    resolveConfirm,
    teardownPrepare,
    settleConfirmed,
    getPhase,
    prepareAwaitingGateRef,
  } = useLazyPrepare({
    beginSending: () => {
      setLinkStep("sending")
      setErrorMessage("")
    },
    canStartEager: () => !(confirmInFlightRef.current || confirmContextRef.current !== null),
    teardownRow: ({ awaitingGate }) => {
      // Invalidate the in-flight token so the runner's resume-check + the
      // forwarded `isCancelled` bail. Reset the synchronous boolean always.
      confirmInFlightAttemptRef.current = null
      confirmInFlightRef.current = false
      // Post-row-persist only: own the synth-row cancellation (the pre-persist
      // window is covered by the SDK's forwarded `isCancelled` gate).
      if (awaitingGate) {
        const ctx = confirmContextRef.current
        if (ctx) {
          TxLifecycleService.getInstance().completeTransaction(
            ctx.queueId,
            QueueStatus.CANCELLED,
            undefined,
            "Cancelled by user before submit",
          )
        }
      }
      // Null the context + ids on EVERY teardown (even awaitingGate === false),
      // else a teardown landing before `onRowPersisted` leaks these refs and
      // permanently wedges `canStartEager`.
      confirmContextRef.current = null
      paylinkIdsRef.current = null
    },
  })

  // USDC balance for the From card (best-effort; defaults to 0 while assets load).
  const balance = useMemo(() => {
    const usdc = assets?.find((a) => a.symbol === "USDC")
    if (!usdc) return 0
    const raw =
      (usdc as unknown as { balance?: number | string; formattedBalance?: string }).balance ??
      (usdc as unknown as { formattedBalance?: string }).formattedBalance ??
      0
    const parsed = typeof raw === "number" ? raw : Number(raw)
    return Number.isFinite(parsed) ? parsed : 0
  }, [assets])

  // Re-render on service/asset changes
  useEffect(() => {}, [paylinkService, assets])

  // Reset state when hidden. Preserve `paylinkParamsRef` while proving so the
  // cancel-reclaim handle survives a transient hide (e.g. backgrounding).
  //
  // the four refund refs (`refundIdsRef`,
  // `refundInFlightAttemptRef`, `refundCancelRequestedRef`,
  // `refundAwaitingPreDispatchAbortRef`) are also protected during the
  // refund steps so a transient hide during refund prove / cancel doesn't
  // drop the state the cancel orchestrator and the SDK-layer `isCancelled`
  // gate need.
  useEffect(() => {
    if (!visible) {
      setLinkStep("amount")
      setLinkAmount("")
      setProvingStage("")
      setProvingElapsed(0)
      setSigning(false)
      setErrorMessage("")
      // Three independent protection windows. The two ref sets are
      // orthogonal — each is protected only by its own state predicate, not
      // by the union, so coupling them via `&&` would preserve stale state.
      // The success-screen state (paylinkUrl, createdTimestamp,
      // successDetail, and the paylinkParamsRef the refund flow reads
      // from) is preserved through BOTH create-protected AND refund-
      // protected windows so refund can complete or return to the
      // success screen with intact data.
      //
      // Immediate-dismiss: onCleaningUp moves the
      // step to "amount" / "success" synchronously; gates rely on the
      // active terminal-state phase, not an intermediate enum value.
      const isCreateProtected = linkStepRef.current === "sending"
      // Refund must ALSO be protected while a
      // refund cancel is in flight (refundCancelRequestedRef === true) or
      // a pre-dispatch abort is pending (refundAwaitingPreDispatchAbortRef
      // === true). Without these, backgrounding the app between the
      // refund-cancel tap and the SDK catch would null
      // refundCancelRequestedRef, causing the SDK to misclassify the
      // AbortError as a real refund failure and write FAILED.
      const isRefundProtected =
        linkStepRef.current === "refunding" ||
        refundCancelRequestedRef.current ||
        refundAwaitingPreDispatchAbortRef.current
      if (!isCreateProtected) {
        // Tear down a live speculative create (reject gate + cancel the row)
        // BEFORE clearing the create-flow refs — `teardownRow` needs
        // `confirmContextRef`'s queueId to cancel the row. No-op unless a
        // speculative prepare is live (a confirmed run is `linkStep ===
        // "sending"`, i.e. create-protected, so it never reaches here).
        teardownPrepare("hidden")
        paylinkIdsRef.current = null
        confirmInFlightAttemptRef.current = null
        confirmInFlightRef.current = false
        confirmContextRef.current = null
      }
      if (!isCreateProtected && !isRefundProtected) {
        paylinkParamsRef.current = null
        setPaylinkUrl("")
        setCreatedTimestamp("")
        setSuccessDetail(undefined)
      }
      if (!isRefundProtected) {
        refundIdsRef.current = null
        refundInFlightAttemptRef.current = null
        refundCancelRequestedRef.current = false
        refundAwaitingPreDispatchAbortRef.current = false
      }
    }
  }, [visible, teardownPrepare])

  // Listen to proving progress events
  useEffect(() => {
    const handleStageStart = ({
      stage,
      startTime,
      operationId,
    }: {
      stage: string
      startTime: number
      operationId?: string
    }) => {
      // Gate stage/elapsed updates on this instance's own operation. The
      // create instance subscribes to the global proving emitter; an
      // unrelated from-history refund's events (a different operationId,
      // owned by the shared RefundFlowProvider) must NOT repaint an open
      // post-create success screen. The refund flow is matched on the
      // refund attempt's id below.
      const isOwnOp =
        operationId === paylinkIdsRef.current?.operationId ||
        operationId === refundIdsRef.current?.operationId
      if (!isOwnOp) return

      setProvingStage(stage)
      provingStartRef.current = startTime
      setProvingElapsed(0)
      if (provingTimerRef.current) clearInterval(provingTimerRef.current)
      provingTimerRef.current = setInterval(() => {
        setProvingElapsed(Math.floor((Date.now() - provingStartRef.current) / 1000))
      }, 1000)

      // Auto-handoff at Mining-stage start for the REFUND flow only. Once
      // the wallet has emitted `emitStageStart(Mining)`, the refund tx is
      // in flight; the activity feed tracks the rest. Mirrors the send-
      // flow handoff at `usePaymentFlow.ts:556-566`. Create flow does NOT
      // auto-dismiss — the user needs the success-screen URL/QR.
      // Gate by `operationId === refundIdsRef.current?.operationId` so a
      // create-flow Mining event doesn't trigger refund dismissal.
      if (
        stage === ProvingStage.Mining &&
        refundIdsRef.current?.operationId === operationId &&
        !refundCancelRequestedRef.current
      ) {
        onDone()
      }
    }

    const handleStageComplete = ({
      stage,
      operationId,
    }: {
      stage: string
      operationId?: string
    }) => {
      if (stage !== ProvingStage.Mining) return
      // Skip a definitively-foreign op's Mining-complete (a from-history refund
      // owned by RefundFlowProvider) so it can't blank this instance's stage.
      // Unscoped completes (no operationId) still clear, preserving prior
      // behavior — mirrors the `isOwnOp` gate on `handleStageStart`.
      const isForeignOp =
        operationId !== undefined &&
        operationId !== paylinkIdsRef.current?.operationId &&
        operationId !== refundIdsRef.current?.operationId
      if (isForeignOp) return
      setProvingStage("")
      if (provingTimerRef.current) clearInterval(provingTimerRef.current)
    }

    const handleReset = () => {
      setProvingStage("")
      setProvingElapsed(0)
      setSigning(false)
      if (provingTimerRef.current) clearInterval(provingTimerRef.current)
    }

    // Freeze / resume the native countdown around the passkey signing modal.
    // `provingProgress` is a global singleton and `createSignFn` is shared by
    // every WebAuthn flow, so gate the *pause* on this flow actually proving
    // (`sending`/`refunding`) — single-flight already prevents concurrent
    // proves, but this keeps an unrelated flow's signing from touching our
    // state. End always clears (idempotent, safe). Sequential assertions in one
    // prove emit start→end→start→end (never nested), so a boolean is enough.
    const handleSigningStart = () => {
      if (linkStepRef.current === "sending" || linkStepRef.current === "refunding") {
        setSigning(true)
      }
    }
    const handleSigningEnd = () => setSigning(false)

    provingProgress.on("stage-start", handleStageStart)
    provingProgress.on("stage-complete", handleStageComplete)
    provingProgress.on("reset", handleReset)
    provingProgress.on("signing-start", handleSigningStart)
    provingProgress.on("signing-end", handleSigningEnd)

    return () => {
      provingProgress.off("stage-start", handleStageStart)
      provingProgress.off("stage-complete", handleStageComplete)
      provingProgress.off("reset", handleReset)
      provingProgress.off("signing-start", handleSigningStart)
      provingProgress.off("signing-end", handleSigningEnd)
      // Intentionally NOT clearing `provingTimerRef.current` here — see
      // mirror comment in `ClaimPaylinkNative.tsx`. Clearing on every
      // listener-re-subscribe (which fires whenever `onDone` identity
      // changes, i.e. every parent render) killed the elapsed counter
      // between stage transitions. Final cleanup lives in the unmount-
      // only effect below.
    }
  }, [onDone])

  // Unmount-only interval cleanup. Decoupled from the listener-
  // subscription effect above so a re-subscription on parent re-render
  // doesn't kill the running proving timer.
  useEffect(() => {
    return () => {
      if (provingTimerRef.current) clearInterval(provingTimerRef.current)
    }
  }, [])

  // shared cancel state machine + double-tap latch +
  // immediate-dismiss contract. `onCleaningUp` synchronously returns the
  // modal to `linkStep = "amount"` (the user's input screen, with their
  // entered amount preserved). The hook's `onAbortDrained` cleans up the
  // in-flight refs once BB native drains.
  const inFlowCancel = useInFlowCancel({
    wallet: obsidionWallet ?? undefined,
    kind: "paylink-create",
    getIds: useCallback(() => paylinkIdsRef.current, []),
    onCleaningUp: useCallback(() => {
      // return to amount with linkAmount preserved.
      setLinkStep("amount")
      setErrorMessage("")
    }, []),
    onAbortDrained: useCallback(() => {
      // Active-prove post-cancel cleanup seam (the `aborted-local` branch).
      // Clears the ids + the drain guard (`confirmContextRef`) + the token +
      // the boolean once BB native finishes draining, releasing the
      // `LocalProvingInFlight` block so the next eager Create arms cleanly.
      // Idempotent with `onPreDispatchAbortTerminalized` (the pre-prove-scope
      // seam); exactly one fires per cancel by window.
      paylinkIdsRef.current = null
      confirmContextRef.current = null
      confirmInFlightAttemptRef.current = null
      confirmInFlightRef.current = false
    }, []),
    onTooLate: useCallback(() => {
      Alert.alert("Paylink submitted", "Paylink already submitted — view it in Activity")
      onDone()
    }, [onDone]),
    onWritebackFailed: useCallback((err) => {
      // Surface the failure inline on the amount screen. Next user gesture
      // (re-tap Send) clears the message via the existing setErrorMessage("")
      // at the top of handleSendTap. The hook's auto-drain subscription
      // independently fires onAbortDrained when BB drains to clean refs.
      console.warn("[SendFundsLink] cancelPreSubmitByQueueId failed; surfacing inline error:", err)
      setErrorMessage(`Cancel failed: ${err instanceof Error ? err.message : "unknown error"}`)
    }, []),
  })

  // Shared "cancel a create that is past Confirm" routine, mirroring SEND's
  // `cancel` wrapper. Used by both the Back tap during the "sending" step and
  // the confirmed-window confirm-sheet dismiss (a swipe after "Create & Copy"
  // but before the "sending" Prop paints). Resets the UI SYNCHRONOUSLY — the
  // runner's AbortError result is a defensive no-op, so nothing else unstrands
  // the UI in the no-active-prove window. Only the UI + token + boolean are
  // reset here; the ids (read by inFlowCancel.cancel's getIds) and the drain
  // guard (confirmContextRef) are cleared by a window-specific seam.
  const cancelSendingCreate = useCallback(() => {
    confirmInFlightAttemptRef.current = null
    confirmInFlightRef.current = false
    setLinkStep("amount")
    setErrorMessage("")
    // Pre-mint window: paylinkIdsRef is null until startTrackingTx resolves.
    // The runner bails at its resume-check (cancelling the just-minted row);
    // confirmContextRef is still null, so there is nothing for the hook to cancel.
    if (!paylinkIdsRef.current) return
    // Post-mint: delegate to the prove-window cancel. Do NOT null paylinkIdsRef
    // (getIds reads it) or confirmContextRef (the drain guard) here — a seam
    // (onAbortDrained / onPreDispatchAbortTerminalized) clears them after BB drains.
    inFlowCancel.cancel()
  }, [inFlowCancel])

  // Centralized helper that clears every refund-flow ref as one atomic
  // bundle. Every terminal branch in the
  // refund pipeline must call this — partial resets leave the
  // visibility-reset effect's `isRefundProtected` predicate stuck true
  // and could let a stray late AbortError clobber a row whose tx already
  // submitted. Hoisted to component scope so onTooLate, the
  // pre-dispatch terminalize callback, and handleCancelPaylink's terminal
  // branches all share one implementation.
  const clearAllRefundRefs = useCallback(() => {
    refundIdsRef.current = null
    refundInFlightAttemptRef.current = null
    refundCancelRequestedRef.current = false
    refundAwaitingPreDispatchAbortRef.current = false
  }, [])

  // hook callback fired after the SDK pre-dispatch
  // abort path terminalizes the refund synth row. Returns the user to the
  // success screen (the source of the refund trigger) and clears all
  // refund-flow refs. Mirrors the claim version in ClaimPaylinkNative.
  const onRefundPreDispatchAbortTerminalized = useCallback(() => {
    clearAllRefundRefs()
    setLinkStep("success")
  }, [clearAllRefundRefs])

  // second `useInFlowCancel`
  // mount. Two mounts is the only mechanically correct option — `kind` is
  // captured at mount via closure inside the hook, so a single instance
  // with kind-switching is not viable. Separate refs, separate callbacks,
  // separate latch from the create-flow mount above.
  const inFlowCancelRefund = useInFlowCancel({
    wallet: obsidionWallet ?? undefined,
    kind: "paylink-refund",
    getIds: useCallback(() => refundIdsRef.current, []),
    onCleaningUp: useCallback(() => {
      // `onCleaningUp` fires exclusively for the `'aborted-local'` (wallet-
      // layer) path. The pre-dispatch flag is set by `handleBack` /
      // `handleRefundCancel` before we know which path the cancel will take;
      // clear it here. The SDK pre-dispatch path uses
      // `onPreDispatchAbortTerminalized` which already clears the flag.
      refundAwaitingPreDispatchAbortRef.current = false
      // return to the success screen (the originating
      // surface where the user tapped "Cancel paylink" / the in-render
      // Cancel button). URL/QR remain visible.
      setLinkStep("success")
      setErrorMessage("")
    }, []),
    onAbortDrained: useCallback(() => {
      // BB-drain ref cleanup for refund. Guard:
      // if `refundAwaitingPreDispatchAbortRef.current === true`, the SDK
      // pre-dispatch abort path is mid-flight and `onPreDispatchAbortTerminalized`
      // owns the cleanup — skip here so we don't clobber its sequence.
      if (refundAwaitingPreDispatchAbortRef.current) return
      refundIdsRef.current = null
      refundInFlightAttemptRef.current = null
      refundCancelRequestedRef.current = false
    }, []),
    onTooLate: useCallback(() => {
      // handleRefundCancel / handleBack set
      // `refundAwaitingPreDispatchAbortRef.current = true` before calling the
      // hook. The hook fires `onTooLate` (not `onCleaningUp`) on the too-late
      // branch, so the flag would otherwise stay armed. With it armed, the
      // visibility-reset effect's `isRefundProtected` predicate stays true
      // and skips ref cleanup; a stray late AbortError in another path could
      // then trigger `stuckRefundCleanupIfNoOpCancel`'s CANCELLED write
      // against a row whose tx already submitted.
      clearAllRefundRefs()
      Alert.alert("Refund submitted", "Refund already submitted — view it in Activity")
      onDone()
    }, [onDone, clearAllRefundRefs]),
    onWritebackFailed: useCallback((err) => {
      // Refund analog: surface the failure inline on the success screen.
      console.warn(
        "[SendFundsLink] refund cancelPreSubmitByQueueId failed; surfacing inline error:",
        err,
      )
      setErrorMessage(`Cancel failed: ${err instanceof Error ? err.message : "unknown error"}`)
    }, []),
    onWalletMissing: useCallback(() => {
      setLinkStep("success")
      Alert.alert("Wallet not initialized", "Please try again")
    }, []),
  })

  // synchronous predicate threaded into the refund hook's `isCancelled`
  // opts. A Back / Cancel tap during the pre-`reconstructPaylinkContract` await flips this
  // to true so both the hook's pre-dispatch gate AND the SDK-layer
  // `isCancelled` gate observe the cancellation request.
  const refundIsCancelled = useCallback(() => refundCancelRequestedRef.current, [])

  // Immediate-dismiss: `useInFlowCancel`'s internal
  // auto-drain subscription owns latch reset + ref cleanup via the
  // `onAbortDrained` callbacks wired on each mount.

  const formatTimestamp = (date: Date): string => {
    const pad = (n: number) => n.toString().padStart(2, "0")
    return `${pad(date.getDate())}-${pad(date.getMonth() + 1)}-${date.getFullYear()} ${pad(
      date.getHours(),
    )}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
  }

  // Face amount of the link for the result's Amount row (e.g. "$25.00").
  const formatAmountDisplay = (amount: string): string => {
    const n = Number(amount)
    if (!Number.isFinite(n)) return `$${amount}`
    return `$${n.toFixed(2)}`
  }

  const claimMethodLabel = (protectionEnabled: boolean, validationType: string): string => {
    if (!protectionEnabled) return "Open link"
    if (validationType === "email") return "Email address"
    if (validationType === "x") return "X handle"
    return validationType
  }

  const splitClaimUrl = (url: string): { claimURL: string; claimURLSuffix: string } => {
    // Display the URL with a trailing "(...)" affordance (matches the screentest
    // design). Always show "(...)" so the share section reads consistently
    // whether or not the URL has a trailing path tail.
    return { claimURL: url, claimURLSuffix: "(...)" }
  }

  const successDetailFor = useCallback(
    (
      paymentLink: string,
      protectionEnabled: boolean,
      validationType: string,
      validationValue: string,
      expirationDays: number,
      amount: string,
      note: string,
    ): NativeSendFundsLinkSuccessDetail => {
      const { claimURL, claimURLSuffix } = splitClaimUrl(paymentLink)
      // Short-window option: `expirationDays === 0` is the sentinel set by the
      // picker's `.testShort` case. Normally `__DEV__`-only;
      // FORCE_TEST_EXPIRY_OPTION temporarily opens it in release.
      const isTestExpiry = (__DEV__ || FORCE_TEST_EXPIRY_OPTION) && expirationDays === 0
      return {
        claimURL,
        claimURLSuffix,
        claimMethod: claimMethodLabel(protectionEnabled, validationType),
        claimableBy: protectionEnabled ? validationValue : "",
        amountFormatted: formatAmountDisplay(amount),
        note,
        counterparty: senderHandle || senderName,
        createdOn: formatTimestamp(new Date()),
        expiryDuration: isTestExpiry ? "~5 min (test)" : `${expirationDays} days`,
        expirationStatus: isTestExpiry
          ? "Expires in ~5 min (test)"
          : `Expires in ${expirationDays} days`,
      }
    },
    [senderHandle, senderName],
  )

  // ─── The single registered create runner (lazy + eager collapse here) ────
  //
  // Mirrors SEND's `startSend`: set the synchronous boolean FIRST; mint the
  // attempt token; `await startTrackingTx`; pre-row resume-check (return on
  // token mismatch — no row to cancel yet); set the context + ids; forward
  // `isCancelled` + `onRowPersisted` (marks the awaiting-gate window) +
  // `onPreDispatchAbortTerminalized` into the create; then DISPATCH BY RESULT
  // SHAPE. Reads the latest draft from `pendingCreateDraftRef` (it is invoked
  // with only the gate). X/Twitter never reaches here — it is routed outside
  // `resolveConfirm` in `handleSendTap`.
  const runPaylinkCreate = useCallback(
    async (gate: Deferred<void>) => {
      // Synchronous double-tap guard — FIRST statement, before any await.
      if (confirmInFlightRef.current || confirmContextRef.current !== null) return
      confirmInFlightRef.current = true

      // Clears the boolean + token + drain-guard context + cancel-routing ids
      // on a non-abort terminal (no drain pending). AbortError results do NOT
      // call this — their cleanup lands via a seam (teardownRow /
      // onPreDispatchAbortTerminalized / onAbortDrained).
      const clearCreateRefs = () => {
        confirmInFlightAttemptRef.current = null
        confirmInFlightRef.current = false
        confirmContextRef.current = null
        paylinkIdsRef.current = null
      }

      const draft = pendingCreateDraftRef.current
      if (!draft) {
        confirmInFlightRef.current = false
        return
      }
      const { amount, note, expirationDays, protectionEnabled, validationType, validationValue } =
        draft
      // Short claim window. The picker's `.testShort` case sends
      // `expirationDays === 0` (sentinel), mapped here to a ~5-min override
      // forwarded to the create hooks. Normally `__DEV__`-only;
      // FORCE_TEST_EXPIRY_OPTION temporarily opens it in release. The sentinel
      // is self-protecting: if `0` ever reached create ungated, `until = now + 0`
      // would fail the `until_claimable > from_claimable` assert and reject.
      const isTestExpiry = (__DEV__ || FORCE_TEST_EXPIRY_OPTION) && expirationDays === 0
      const expirySecondsOverride = isTestExpiry ? PAYLINK_TEST_EXPIRY_SECONDS : undefined

      const usdcAsset = assets?.find((a) => a.symbol === "USDC")
      if (!usdcAsset) {
        console.log("[SendFundsLink] ERROR: USDC not found in assets")
        setErrorMessage("USDC token not found")
        setLinkStep("amount")
        confirmInFlightRef.current = false
        return
      }
      if (!paylinkService) {
        setErrorMessage("Payment service not initialized")
        setLinkStep("amount")
        confirmInFlightRef.current = false
        return
      }

      const attemptId = Symbol("paylink-create")
      confirmInFlightAttemptRef.current = attemptId

      const txLifecycleService = TxLifecycleService.getInstance()
      let queueId: string
      try {
        queueId = await txLifecycleService.startTrackingTx(
          PaylinkActionEnum.PAY,
          240000,
          paylinkService,
        )
      } catch (mintErr) {
        console.log("[SendFundsLink] startTrackingTx failed:", mintErr)
        setErrorMessage(mintErr instanceof Error ? mintErr.message : "Failed to start paylink")
        setLinkStep("amount")
        confirmInFlightAttemptRef.current = null
        confirmInFlightRef.current = false
        return
      }

      // Pre-row resume-check: the token was invalidated during the
      // `startTrackingTx` await (a Back/dismiss). No synth row exists yet, so
      // cancel the just-minted queueId and bail before the create. The
      // boolean/UI were already reset by the synchronous handleBack/teardownRow.
      if (confirmInFlightAttemptRef.current !== attemptId) {
        txLifecycleService.completeTransaction(
          queueId,
          QueueStatus.CANCELLED,
          undefined,
          "Cancelled by user before submit",
        )
        return
      }

      const operationId = nextOperationId("paylink-create")
      // Context holder (drain guard) + the post-confirm cancel route handleBack
      // reads via `inFlowCancel.cancel()`'s getIds.
      confirmContextRef.current = { queueId, operationId }
      paylinkIdsRef.current = { queueId, operationId }

      const lazyOpts = {
        confirmGate: gate.promise,
        isCancelled: () => confirmInFlightAttemptRef.current !== attemptId,
        // Axis C: the SDK persisted the synth row — open the awaiting-gate
        // window so a teardown past this point owns the row-cancel.
        onRowPersisted: () => {
          prepareAwaitingGateRef.current = true
        },
        // Pre-prove-scope cancel seam (where `onAbortDrained` never fires):
        // the front-core fires this on its pre-dispatch `isCancelled` gate.
        // Idempotently clear the boolean + token + context + ids.
        onPreDispatchAbortTerminalized: () => {
          confirmInFlightAttemptRef.current = null
          confirmInFlightRef.current = false
          confirmContextRef.current = null
          paylinkIdsRef.current = null
        },
      }

      let result:
        | Awaited<ReturnType<typeof createDirectPaylink>>
        | Awaited<ReturnType<typeof createEmailPaylink>>
        | undefined
      try {
        if (protectionEnabled && validationType === "email") {
          result = await createEmailPaylink(
            { queueId, operationId },
            amount,
            expirationDays,
            validationValue,
            usdcAsset,
            lazyOpts,
            expirySecondsOverride,
          )
        } else {
          result = await createDirectPaylink(
            { queueId, operationId },
            amount,
            expirationDays,
            usdcAsset,
            lazyOpts,
            expirySecondsOverride,
          )
        }
      } finally {
        // Axis C: close the awaiting-gate window once the create settles.
        prepareAwaitingGateRef.current = false
      }

      // ─── Dispatch by result SHAPE. A bare generic `{ success: false }` is a
      // genuinely pre-submit failure — the create hooks flag a post-submit
      // failure (tx on-chain, a later step threw) as `submittedTrackingFailed`.
      // AbortError → seam-owned (teardownRow / onPreDispatchAbortTerminalized /
      // onAbortDrained) + the synchronous handleBack reset. Do NOTHING here —
      // in particular do NOT clear confirmContextRef/paylinkIdsRef (the
      // active-prove drain guard is held until onAbortDrained).
      if (result?.error === "AbortError") {
        return
      }

      if (!result?.success || !result.paymentLink) {
        // On-chain evidence: the deploy tx submitted but a post-submit step
        // failed (the create hook flags it). Process unconditionally (covers a
        // too-late cancel), clear refs, surface in Activity.
        if (result?.submittedTrackingFailed) {
          console.log("[SendFundsLink] paylink submitted but tracking failed:", result.error)
          clearCreateRefs()
          Alert.alert(
            "Paylink submitted",
            "Tx submitted on-chain but local tracking failed. View it in Activity to monitor or refund via grace period.",
          )
          onDone()
          return
        }
        // Generic failure (genuinely pre-submit). Write the error UI
        // ONLY when the token still matches (a live run); a token-mismatched
        // generic failure is a stale/abandoned pre-submit run whose tx never
        // submitted — drop the UI write so the fresh attempt isn't clobbered.
        // Clear refs idempotently regardless (no leak).
        if (confirmInFlightAttemptRef.current === attemptId) {
          const message = result?.error || "Failed to create paylink"
          console.log("[SendFundsLink] ERROR: paylink creation failed:", message)
          setErrorMessage(message)
          setLinkStep("amount")
        }
        clearCreateRefs()
        return
      }

      // ─── Success terminal ───────────────────────────────────────────────
      // Auto-copy first so the link is in the paste-buffer even if the user
      // dismisses the success sheet immediately. Copy the actionable
      // `zkmoney://` deeplink (see deeplinkPaylinkUrl) — the UI still shows the
      // clean `claim.zk.money` form.
      try {
        await Clipboard.setStringAsync(deeplinkPaylinkUrl(result.paymentLink))
      } catch (clipboardError) {
        console.log("[SendFundsLink] Clipboard write failed:", clipboardError)
        setErrorMessage("Failed to copy link")
        setLinkStep("amount")
        // The deploy tx already succeeded; keep the row in its pre-mining
        // state (the polling loop reconciles to SUCCESS) and clear only the
        // local in-flight bookkeeping refs.
        clearCreateRefs()
        return
      }

      setPaylinkUrl(result.paymentLink)
      setCreatedTimestamp(formatTimestamp(new Date()))
      paylinkParamsRef.current = result.paylinkParams ?? null
      setSuccessDetail(
        successDetailFor(
          result.paymentLink,
          protectionEnabled,
          validationType,
          validationValue,
          expirationDays,
          amount,
          note,
        ),
      )
      setLinkStep("success")
      clearCreateRefs()
      // Clear the hook's prepare state on the confirmed success terminal so a
      // later confirm screen doesn't read a stale "confirmed" phase.
      settleConfirmed()
    },
    [
      createEmailPaylink,
      createDirectPaylink,
      assets,
      successDetailFor,
      paylinkService,
      onDone,
      settleConfirmed,
      prepareAwaitingGateRef,
    ],
  )

  // Register the speculative runner (render-phase, after definition). The hook
  // reads the latest runner via its own ref, so `armPrepare` / `resolveConfirm`
  // always invoke this closure even as its identity churns on balance refresh.
  registerRunPrepare(runPaylinkCreate)

  // ─── Confirm tap ("Create & Copy") ───────────────────────────────────────
  //
  // X/Twitter is routed OUTSIDE the lazy path (it never arms a speculative
  // prepare): preserve today's exact behavior — mint the queueId, write the
  // CANCELLED row (user-visible Activity state), surface "not yet supported".
  // Direct + email resolve the live speculative gate (or eager-start the runner
  // when no live prepare exists — TTL-expired or Confirm-before-arm).
  const handleSendTap = useCallback(
    (event: {
      nativeEvent: {
        amount: string
        note: string
        expirationDays: number
        protectionEnabled: boolean
        validationType: string
        validationValue: string
      }
    }) => {
      const { amount, note, expirationDays, protectionEnabled, validationType, validationValue } =
        event.nativeEvent
      setLinkAmount(amount)
      setErrorMessage("")

      if (protectionEnabled && validationType !== "email") {
        // X/Twitter protection — not yet supported. Mint the queueId + write
        // the CANCELLED row + surface the message (Activity parity).
        setLinkStep("sending")
        void (async () => {
          if (!paylinkService) {
            setErrorMessage("Payment service not initialized")
            setLinkStep("amount")
            return
          }
          const txLifecycleService = TxLifecycleService.getInstance()
          let queueId: string
          try {
            queueId = await txLifecycleService.startTrackingTx(
              PaylinkActionEnum.PAY,
              240000,
              paylinkService,
            )
          } catch (mintErr) {
            console.log("[SendFundsLink] startTrackingTx failed:", mintErr)
            setErrorMessage(mintErr instanceof Error ? mintErr.message : "Failed to start paylink")
            setLinkStep("amount")
            return
          }
          console.log("[SendFundsLink] ERROR: unsupported validationType:", validationType)
          setErrorMessage(`${validationType} protection not yet supported`)
          setLinkStep("amount")
          // The just-minted queueId never reached the wallet; writing CANCELLED
          // keeps the synth row consistent with what actually happened.
          txLifecycleService.completeTransaction(
            queueId,
            QueueStatus.CANCELLED,
            undefined,
            "Cancelled — unsupported protection type",
          )
        })()
        return
      }

      // Direct + email: resolve the live speculative gate armed by the
      // confirm-step effect (or eager-start the runner when no live prepare
      // exists — TTL-expired or Confirm-before-arm). The confirm sheet is
      // read-only, so this draft equals the armed draft; re-setting it covers
      // the eager-fallback path where the effect never armed.
      pendingCreateDraftRef.current = {
        amount,
        note,
        expirationDays,
        protectionEnabled,
        validationType,
        validationValue,
      }
      resolveConfirm()
    },
    [paylinkService, resolveConfirm],
  )

  // ─── Amount → confirm (React-owned step, mirrors SEND) ───────────────────
  //
  // The native "Create link" tap fires `onCreateLink(draft)`; React stores the
  // draft and flips `linkStep` to "confirm", pushing it back down as the `step`
  // Prop (the native sheet is bound to `step == "confirm"`). The confirm-step
  // effect below then arms the speculative create. X/Twitter is NOT special-
  // cased here — the confirm sheet still shows for it; the effect skips arming
  // and "Create & Copy" routes it to the eager "not yet supported" path.
  const handleCreateLink = useCallback(
    (event: {
      nativeEvent: {
        amount: string
        note: string
        expirationDays: number
        protectionEnabled: boolean
        validationType: string
        validationValue: string
      }
    }) => {
      const { amount, note, expirationDays, protectionEnabled, validationType, validationValue } =
        event.nativeEvent
      setLinkAmount(amount)
      setErrorMessage("")
      pendingCreateDraftRef.current = {
        amount,
        note,
        expirationDays,
        protectionEnabled,
        validationType,
        validationValue,
      }
      setLinkStep("confirm")
    },
    [],
  )

  // ─── Lazy-start arm (confirm-step effect, mirrors SEND) ──────────────────
  //
  // While on the confirm step, arm a speculative paylink-create so sim + TEE
  // finalize overlap the user's dwell (the runner runs behind the SDK's
  // confirmGate). Cleanup (`teardownPrepare("left-confirm")`) fires on leaving
  // the step: a dismiss → "amount" tears the speculative run down; Confirm →
  // "sending" no-ops (phase is already "confirmed"). Keyed on the stable USDC
  // address (not the churning `assets` object) and the stable `paylinkService`
  // so a balance refresh on the confirm step does NOT re-arm (guards the
  // re-arm-loop class). X/Twitter-protected create stays eager (never arms).
  // The draft is read from a ref, not a dep: every re-confirm goes amount →
  // confirm, so `linkStep` is the trigger and the ref is current by then.
  const usdcAddress = assets?.find((a) => a.symbol === "USDC")?.address
  useEffect(() => {
    if (linkStep !== "confirm") return
    const draft = pendingCreateDraftRef.current
    if (!draft) return
    if (draft.protectionEnabled && draft.validationType !== "email") return
    // The runner needs USDC + the paylink service; without them it would bail
    // with an error and bounce back to "amount" during the speculative phase.
    if (!usdcAddress || !paylinkService) return
    // Don't speculate while a prior create is in flight / draining — mirrors
    // the runner's own double-tap/drain guard.
    if (confirmInFlightRef.current || confirmContextRef.current !== null) return
    armPrepare(
      paylinkFingerprint(
        draft.amount,
        draft.expirationDays,
        draft.protectionEnabled,
        draft.validationType,
        draft.validationValue,
      ),
    )
    return () => {
      teardownPrepare("left-confirm")
    }
  }, [linkStep, usdcAddress, paylinkService, armPrepare, teardownPrepare])

  // ─── Confirm-sheet dismiss (swipe / X), routed by prepare phase ──────────
  //
  // A dismiss while still speculative tears the prepare down + returns to
  // "amount". A dismiss in the confirmed window — a swipe after "Create & Copy"
  // but before React's "sending" Prop paints (the native sheet is still bound
  // to `step == "confirm"`, so it is swipe-dismissable) — must route to the
  // post-confirm cancel, NOT a bare teardown: `teardownPrepare` no-ops on the
  // confirmed phase, so a bare `setLinkStep("amount")` would strand a live
  // create behind an "amount" UI. Mirrors SEND's `onCancelConfirm`.
  const handleCancelConfirm = useCallback(() => {
    routeConfirmDismiss(getPhase(), {
      onConfirmed: cancelSendingCreate,
      onSpeculative: () => {
        teardownPrepare("dismiss")
        setLinkStep("amount")
      },
    })
  }, [getPhase, teardownPrepare, cancelSendingCreate])

  // Tear down a live speculative prepare on full unmount (reject the gate +
  // cancel the row + release the anchor pin). `teardownPrepare` no-ops unless
  // a speculative prepare is live, so a confirmed run is left alone. The
  // visible → false case is handled in the visibility-reset effect above.
  useEffect(() => {
    return () => {
      teardownPrepare("unmount")
    }
  }, [teardownPrepare])

  // Copy/share the actionable `zkmoney://` deeplink (see deeplinkPaylinkUrl);
  // the success screen keeps displaying the clean `claim.zk.money` form.
  const handleCopyLink = useCallback(async () => {
    if (paylinkUrl) {
      try {
        await Clipboard.setStringAsync(deeplinkPaylinkUrl(paylinkUrl))
      } catch (e) {
        console.log("[SendFundsLink] Clipboard.setStringAsync failed:", e)
      }
    }
  }, [paylinkUrl])

  const handleShareLink = useCallback(async () => {
    if (paylinkUrl) {
      await Share.share({ url: deeplinkPaylinkUrl(paylinkUrl) })
    }
  }, [paylinkUrl])

  // refund trigger from the success sheet's "Cancel
  // paylink" CTA. Routes through the cancel-orchestrator pattern (the
  // second `useInFlowCancel` mount above) so the user can abort the refund
  // prove via the dedicated Cancel button rendered on the `"refunding"`
  // step. Mirrors `handleSendTap`'s Symbol-guarded pre-mint + SDK dispatch.
  const handleCancelPaylink = useCallback(async () => {
    // synchronous double-tap guard (mirror handleSendTap:291-293).
    if (refundInFlightAttemptRef.current !== null) {
      return
    }
    setErrorMessage("")

    // Resolve the backing row from storage by its link. Storage is the source
    // of truth for refund: it carries the claim-window timestamps (to pick
    // grace-vs-expired) and, after a restart when the in-memory ref is null,
    // the persisted params decoded from the row's own link.
    let backingRow: PaylinkTransaction | undefined
    try {
      const txs = await TransactionStorage.get().getTransactions()
      backingRow = txs.find((t) => (t as PaylinkTransaction).paylink === paylinkUrl) as
        | PaylinkTransaction
        | undefined
    } catch (lookupErr) {
      console.log("[SendFundsLink] refund row lookup failed:", lookupErr)
    }

    // Fast path: same-session ref. Otherwise reconstruct from the row's own
    // persisted link (creator-side decode, never an external share URL).
    const paylinkParams =
      paylinkParamsRef.current ?? (backingRow ? await refundParamsFromRow(backingRow) : null)
    if (!paylinkParams) {
      onDone()
      return
    }

    // Grace vs expired from the persisted window; default `true` (just-created,
    // same-session) when the row/timestamp isn't available.
    const nowSec = Math.floor(Date.now() / 1000)
    const gracePeriod = backingRow ? isPaylinkWithinGracePeriod(backingRow, nowSec) : true

    // mint per-attempt Symbol synchronously at function entry; reset
    // ALL four refund-flow refs so a prior hung-attempt's lingering refs
    // don't poison this fresh attempt. Flip to `"refunding"` BEFORE any
    // await so the user has an abort affordance (the dedicated Cancel
    // button in the refunding render) immediately.
    const attemptId = Symbol("refund-attempt")
    refundInFlightAttemptRef.current = attemptId
    refundIdsRef.current = null
    refundCancelRequestedRef.current = false
    refundAwaitingPreDispatchAbortRef.current = false
    setLinkStep("refunding")

    if (!paylinkService) {
      Alert.alert("Refund failed", "Payment service not initialized")
      refundInFlightAttemptRef.current = null
      setLinkStep("success")
      return
    }
    const txLifecycleService = TxLifecycleService.getInstance()
    // Refund AbortError cleanup helper. When
    // `refundAwaitingPreDispatchAbortRef.current` is STILL true at AbortError
    // time, `requestLocalCancel` returned `'no-active-prove'` /
    // `'suspended-no-op'` — neither `onCleaningUp` nor
    // `onPreDispatchAbortTerminalized` fired. Without this cleanup the synth
    // row is orphaned in PROVING and the refund refs stay stuck, silently
    // blocking the next "Cancel paylink" tap via the entry guard at line 705.
    // No-op when the flag is already false (the happy and aborted-local
    // paths). linkStep is already "success" from handleRefundCancel/handleBack.
    const stuckRefundCleanupIfNoOpCancel = (
      txService: ReturnType<typeof TxLifecycleService.getInstance>,
    ): void => {
      if (!refundAwaitingPreDispatchAbortRef.current) return
      const stuckIds = refundIdsRef.current
      if (stuckIds) {
        txService.completeTransaction(
          stuckIds.queueId,
          QueueStatus.CANCELLED,
          undefined,
          "Cancelled by user before submit",
        )
      }
      clearAllRefundRefs()
    }
    let queueId: string
    try {
      queueId = await txLifecycleService.startTrackingTx(
        PaylinkActionEnum.CLAIM_BACK,
        240000,
        paylinkService,
      )
    } catch (mintErr) {
      console.log("[SendFundsLink] refund startTrackingTx failed:", mintErr)
      refundInFlightAttemptRef.current = null
      setLinkStep("success")
      Alert.alert(
        "Refund failed",
        mintErr instanceof Error ? mintErr.message : "Failed to start refund",
      )
      return
    }

    // Post-await Symbol guard. If Cancel/Back was tapped during the
    // `startTrackingTx` await, the captured token is no longer current.
    // Tear down the just-minted synth row so no orphan PROVING row is
    // left behind, and bail before the SDK is dispatched.
    if (refundInFlightAttemptRef.current !== attemptId) {
      txLifecycleService.completeTransaction(
        queueId,
        QueueStatus.CANCELLED,
        undefined,
        "Cancelled by user before submit",
      )
      return
    }

    const operationId = nextOperationId("paylink-refund")
    const ids = { queueId, operationId }
    refundIdsRef.current = ids

    try {
      // `gracePeriod` is derived from the row's persisted claim window
      // (`now < fromClaimable`), so the hook picks `refund_pre_claim` vs
      // `refund_post_claim` correctly after a restart. The hook owns
      // `kind: "paylink-refund"` internally; we forward the cancel predicate +
      // the pre-dispatch terminalize callback so an in-flow Cancel during the
      // SDK pre-leaf (`reconstructPaylinkContract`) window is observed at all
      // three layers.
      if (paylinkParams.paylinkType === "paylinkDirect") {
        const result = await refundDirectPaylink(ids, paylinkParams, gracePeriod, {
          isCancelled: refundIsCancelled,
          onPreDispatchAbortTerminalized: onRefundPreDispatchAbortTerminalized,
        })
        if (result.success) {
          // Happy-path: refund mined; dismiss the success sheet.
          clearAllRefundRefs()
          onDone()
          return
        }
        if (result.error === "AbortError") {
          // handleBack / handleRefundCancel set refundAwaitingPreDispatchAbortRef
          // = true before calling the hook. For the `'aborted-local'` path,
          // the hook's `onCleaningUp` cleared it. For the SDK pre-dispatch
          // terminalize path, `onPreDispatchAbortTerminalized` cleared it.
          // If it's STILL true here, the wallet
          // returned `'no-active-prove'` / `'suspended-no-op'` and neither
          // callback fired — refs would otherwise be stranded, silently
          // blocking the next Cancel paylink tap via the entry guard.
          // Terminalize the synth row and clear refs so the user can retry.
          stuckRefundCleanupIfNoOpCancel(txLifecycleService)
          return
        }
        if (result.error && result.error.startsWith("Submitted; tracking failed")) {
          // SubmittedPendingRecordPersistError: tx is on-chain but local
          // tracking failed. Mirror the `'too-late'` UX — surface in
          // Activity, dismiss the success sheet.
          clearAllRefundRefs()
          Alert.alert(
            "Refund submitted",
            "Tx submitted on-chain but local tracking failed. View it in Activity to monitor.",
          )
          onDone()
          return
        }
        // Genuine refund failure.
        clearAllRefundRefs()
        setLinkStep("success")
        Alert.alert("Refund failed", result.error ?? "Failed to refund paylink")
        return
      }
      const result = await refundPayment(ids, paylinkParams, gracePeriod, {
        isCancelled: refundIsCancelled,
        onPreDispatchAbortTerminalized: onRefundPreDispatchAbortTerminalized,
      })
      if (result.success) {
        clearAllRefundRefs()
        onDone()
        return
      }
      if (result.error === "AbortError") {
        // Symmetric with direct-paylink path: clear stranded refs from
        // the no-op cancel path.
        stuckRefundCleanupIfNoOpCancel(txLifecycleService)
        return
      }
      if (result.error && result.error.startsWith("Submitted; tracking failed")) {
        clearAllRefundRefs()
        Alert.alert(
          "Refund submitted",
          "Tx submitted on-chain but local tracking failed. View it in Activity to monitor.",
        )
        onDone()
        return
      }
      clearAllRefundRefs()
      setLinkStep("success")
      Alert.alert("Refund failed", result.error ?? "Failed to refund paylink")
    } catch (error) {
      const isAbort =
        error instanceof Error && (error.name === "AbortError" || error.message === "AbortError")
      if (isAbort) {
        // Symmetric with result-AbortError paths: clear stranded refs if
        // SDK threw without firing the terminalize
        // callback.
        stuckRefundCleanupIfNoOpCancel(txLifecycleService)
        return
      }
      console.error("Failed to cancel paylink:", error)
      clearAllRefundRefs()
      setLinkStep("success")
      Alert.alert("Refund failed", error instanceof Error ? error.message : "Unknown error")
    }
  }, [
    refundPayment,
    refundDirectPaylink,
    paylinkService,
    paylinkUrl,
    onDone,
    refundIsCancelled,
    onRefundPreDispatchAbortTerminalized,
    clearAllRefundRefs,
  ])

  // explicit Cancel-during-
  // refund-prove affordance, bound to the dedicated Cancel button in the
  // `"refunding"` SwiftUI render. Same body as `handleBack`'s refunding
  // branch below.
  //
  // The wrapper-level `setLinkStep("success")` is load-bearing for the
  // `'no-active-prove'` / `'suspended-no-op'` paths. When
  // `requestLocalCancel` returns `'no-active-prove'`
  // (e.g., a Cancel during the `startTrackingTx` await, before
  // `withProvingScope` registered a context), the hook's `onCleaningUp`
  // does NOT fire — the 4-branch state machine treats no-active /
  // suspended as defensive no-ops. Setting step to `"success"`
  // synchronously in the wrapper covers BOTH paths: when cancel returns
  // `'aborted-local'`, the hook's onCleaningUp also sets `"success"`
  // (idempotent), and when cancel is a no-op, the wrapper has already
  // moved the user back.
  const handleRefundCancel = useCallback(() => {
    if (linkStep !== "refunding") return
    if (refundIdsRef.current !== null) {
      // Post-dispatch window — ids have landed; delegate to the hook.
      refundCancelRequestedRef.current = true
      refundAwaitingPreDispatchAbortRef.current = true
      setLinkStep("success")
      inFlowCancelRefund.cancel()
      return
    }
    // Pre-dispatch window — Symbol minted but ids not yet stored.
    // Invalidate the token so the resuming handler closure bails;
    // synchronously reset to "success" (the source of the refund trigger).
    if (refundInFlightAttemptRef.current !== null) {
      refundInFlightAttemptRef.current = null
      refundCancelRequestedRef.current = false
      setLinkStep("success")
    }
  }, [linkStep, inFlowCancelRefund])

  const handleBack = useCallback(() => {
    // paylink-create cancel during the sending step. Shared with the
    // confirmed-window confirm-sheet dismiss via `cancelSendingCreate`.
    if (linkStep === "sending") {
      cancelSendingCreate()
      return
    }
    // refund-flow handleBack.
    // Ids-first ordering (mirror ClaimPaylinkNative's pattern). The
    // dedicated `handleRefundCancel` covers the in-render Cancel button;
    // this handles the OS/nav Back during the same windows.
    if (linkStep === "refunding") {
      // (a) Post-dispatch window — ids have landed; delegate to the hook.
      // setLinkStep("success") synchronously here matches handleRefundCancel
      // (see comment there): covers both
      // 'aborted-local' (where onCleaningUp also sets success, idempotent)
      // and 'no-active-prove' / 'suspended-no-op' paths where the hook
      // would otherwise leave the modal stranded on "refunding".
      if (refundIdsRef.current !== null) {
        refundCancelRequestedRef.current = true
        refundAwaitingPreDispatchAbortRef.current = true
        setLinkStep("success")
        inFlowCancelRefund.cancel()
        return
      }
      // (b) Pre-dispatch window — Symbol minted but ids not yet stored.
      // Invalidate the token so the resuming handler closure bails;
      // synchronously reset to "success" (the source of the refund
      // trigger).
      if (refundInFlightAttemptRef.current !== null) {
        refundInFlightAttemptRef.current = null
        refundCancelRequestedRef.current = false
        setLinkStep("success")
        return
      }
      return
    }
    onBack()
  }, [linkStep, cancelSendingCreate, inFlowCancelRefund, onBack])

  return (
    <NativeSendFundsLinkView
      style={[StyleSheet.absoluteFill, { zIndex: 1 }]}
      pointerEvents={visible ? "auto" : "none"}
      visible={visible}
      step={linkStep}
      amount={linkAmount}
      provingStage={provingStage}
      provingElapsed={provingElapsed}
      signing={signing}
      paylinkUrl={paylinkUrl}
      createdTimestamp={createdTimestamp}
      errorMessage={errorMessage}
      senderName={senderName}
      senderHandle={senderHandle}
      balance={balance}
      userAddress={userTag ? `${userTag}.zk.money` : "zk.money"}
      successDetail={successDetail}
      showTestExpiryOption={__DEV__ || FORCE_TEST_EXPIRY_OPTION}
      onBack={handleBack}
      onSendTap={handleSendTap}
      onCreateLink={handleCreateLink}
      onCancelConfirm={handleCancelConfirm}
      onCopyLink={handleCopyLink}
      onShareLink={handleShareLink}
      onCancelPaylink={handleCancelPaylink}
      onRefundCancel={handleRefundCancel}
      onDone={onDone}
    />
  )
}
