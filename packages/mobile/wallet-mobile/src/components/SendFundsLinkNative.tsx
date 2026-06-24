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
  usePaylinkEmail,
  usePaylink,
  useAssetContext,
  useAztecContext,
} from "@obsidion/front-core"
import {
  nextOperationId,
  PaylinkActionEnum,
  QueueStatus,
  makeAbortError,
  type PaylinkParams,
} from "@obsidion/sdk"
import { useCurrentWalletIdentity } from "../profile/useUserProfile"
import { useInFlowCancel } from "../hooks/useInFlowCancel"
import {
  type Deferred,
  LAZY_PREPARE_TTL_MS,
  makeDeferred,
  fingerprint,
  lazyLog,
} from "../hooks/lazyStart"

/**
 * Lazy-start: per-attempt state for a speculative direct-paylink create. All
 * cancel/confirm bookkeeping lives on the attempt object (NOT shared refs) so
 * a dismiss-then-reopen of the confirm sheet can never let a new attempt
 * corrupt an in-flight one (Codex round-4/round-5). Closures bind their
 * specific `attempt`; `currentAttemptRef` points at the live one.
 */
interface LazyPaylinkAttempt {
  queueId: string
  operationId: string
  fingerprint: string
  gate: Deferred<void>
  rowPersisted: boolean
  rowCancelled: boolean
  abandoned: boolean
  confirmed: boolean
  // Post-confirm Back/Cancel request. Forwarded as `isCancelled` to
  // `createDirectPaylink` so the SDK pre-dispatch gates abort a confirmed run
  // before it submits (the speculative phase uses gate-reject, not this flag,
  // so this is only ever true after confirm — no speculative double-cancel).
  cancelRequested: boolean
  ttlTimer: ReturnType<typeof setTimeout> | null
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
type SendLinkStep =
  | "intro"
  | "amount"
  | "confirm"
  | "sending"
  | "success"
  | "share"
  | "refunding"

interface SendFundsLinkNativeProps {
  visible: boolean
  onBack: () => void
  onDone: () => void
}

export function SendFundsLinkNative({ visible, onBack, onDone }: SendFundsLinkNativeProps) {
  // First step shown is `amount`. The `intro` step previously hosted here
  // moved out into its own `NativePaymentLinkIntroSheetView` overlay on
  // the NewPayment page (presented at the payments.tsx level), so this
  // full-screen modal now opens straight into amount entry.
  const [linkStep, setLinkStep] = useState<SendLinkStep>("amount")
  const [linkAmount, setLinkAmount] = useState("")
  const [provingStage, setProvingStage] = useState("")
  const [provingElapsed, setProvingElapsed] = useState(0)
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
  // attempt-token guard. handleSendTap awaits
  // `startTrackingTx` BEFORE minting paylink ids; if the user taps Back
  // during that await, handleBack invalidates this token. When the await
  // resolves, handleSendTap detects the invalidation, completes the just-
  // minted synth row as CANCELLED, and bails before invoking the wallet —
  // closes the orphan-prove window the caller-pre-mint refactor opened.
  const inFlightAttemptRef = useRef<symbol | null>(null)
  // Lazy-start: the live speculative direct-paylink attempt (armed at
  // confirm-sheet mount). Per-attempt state — see LazyPaylinkAttempt.
  const currentAttemptRef = useRef<LazyPaylinkAttempt | null>(null)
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
  const {
    createEmailPaylink,
    refundPayment,
    scheduleEmailNotificationOnSuccess,
    paylinkService,
  } = paylinkHook
  const directHook = usePaylink()
  const { createDirectPaylink, refundPaylink: refundDirectPaylink } = directHook
  const { assets } = useAssetContext()
  const currentWalletIdentity = useCurrentWalletIdentity()
  const senderName = currentWalletIdentity.name
  const senderHandle = currentWalletIdentity.handle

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
  useEffect(() => { }, [paylinkService, assets])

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
        paylinkIdsRef.current = null
        inFlightAttemptRef.current = null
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
  }, [visible])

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

    const handleStageComplete = ({ stage }: { stage: string }) => {
      if (stage === ProvingStage.Mining) {
        setProvingStage("")
        if (provingTimerRef.current) clearInterval(provingTimerRef.current)
      }
    }

    const handleReset = () => {
      setProvingStage("")
      setProvingElapsed(0)
      if (provingTimerRef.current) clearInterval(provingTimerRef.current)
    }

    provingProgress.on("stage-start", handleStageStart)
    provingProgress.on("stage-complete", handleStageComplete)
    provingProgress.on("reset", handleReset)

    return () => {
      provingProgress.off("stage-start", handleStageStart)
      provingProgress.off("stage-complete", handleStageComplete)
      provingProgress.off("reset", handleReset)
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
      // BB-drain ref cleanup. The post-await SDK closures in
      // handleSendTap gate on inFlightAttemptRef's Symbol — clearing it
      // once BB finishes ensures a stale resume bails. paylinkIdsRef
      // becomes available for the next attempt to populate.
      paylinkIdsRef.current = null
      inFlightAttemptRef.current = null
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
      console.warn(
        "[SendFundsLink] cancelPreSubmitByQueueId failed; surfacing inline error:",
        err,
      )
      setErrorMessage(
        `Cancel failed: ${err instanceof Error ? err.message : "unknown error"}`,
      )
    }, []),
  })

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
      setErrorMessage(
        `Cancel failed: ${err instanceof Error ? err.message : "unknown error"}`,
      )
    }, []),
    onWalletMissing: useCallback(() => {
      setLinkStep("success")
      Alert.alert("Wallet not initialized", "Please try again")
    }, []),
  })

  // synchronous predicate threaded into the refund hook's `isCancelled`
  // opts. A Back / Cancel tap during the pre-`consumeNote` await flips this
  // to true so both the hook's pre-dispatch gate AND the SDK-layer
  // `isCancelled` gate observe the cancellation request.
  const refundIsCancelled = useCallback(() => refundCancelRequestedRef.current, [])

  // Immediate-dismiss: `useInFlowCancel`'s internal
  // auto-drain subscription owns latch reset + ref cleanup via the
  // `onAbortDrained` callbacks wired on each mount.

  const formatTimestamp = (date: Date): string => {
    const pad = (n: number) => n.toString().padStart(2, "0")
    return `${pad(date.getDate())}-${pad(date.getMonth() + 1)}-${date.getFullYear()} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
  }

  const formatAmountDisplay = (amount: string): string => {
    const n = Number(amount)
    if (!Number.isFinite(n)) return `-$${amount}`
    return `-$${n.toFixed(2)}`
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
    ): NativeSendFundsLinkSuccessDetail => {
      const { claimURL, claimURLSuffix } = splitClaimUrl(paymentLink)
      return {
        claimURL,
        claimURLSuffix,
        claimMethod: claimMethodLabel(protectionEnabled, validationType),
        claimableBy: protectionEnabled ? validationValue : "",
        amountFormatted: formatAmountDisplay(amount),
        counterparty: senderHandle || senderName,
        createdOn: formatTimestamp(new Date()),
        expirationStatus: `Expires in ${expirationDays} days`,
      }
    },
    [senderHandle, senderName],
  )

  const handleSendTap = useCallback(
    async (event: {
      nativeEvent: {
        amount: string
        expirationDays: number
        protectionEnabled: boolean
        validationType: string
        validationValue: string
      }
    }) => {
      const { amount, expirationDays, protectionEnabled, validationType, validationValue } =
        event.nativeEvent
      // Lazy-start: a Confirm tap that matches a live speculative attempt
      // resolves ITS gate; the detached continuation (handleConfirmMount) owns
      // the result. Checked BEFORE the eager double-tap guard so the attempt
      // the speculative prepare armed isn't swallowed (Codex round-1/round-5).
      const fpTap = paylinkFingerprint(
        amount,
        expirationDays,
        protectionEnabled,
        validationType,
        validationValue,
      )
      const liveAttempt = currentAttemptRef.current
      if (liveAttempt && liveAttempt.fingerprint === fpTap && !liveAttempt.abandoned) {
        liveAttempt.confirmed = true
        if (liveAttempt.ttlTimer) {
          clearTimeout(liveAttempt.ttlTimer)
          liveAttempt.ttlTimer = null
        }
        setLinkAmount(amount)
        setErrorMessage("")
        setLinkStep("sending")
        lazyLog("confirm paylink (gate opened)")
        liveAttempt.gate.resolve()
        return
      }
      // Eager fallback (no speculative attempt armed). Adversarial round-1
      // HIGH: synchronous double-tap guard mirroring
      // `usePaymentFlow.handleConfirmSend`'s `confirmInFlightRef`. Without it,
      // two rapid taps both mint two queueIds via `startTrackingTx`, race to
      // call the wallet, and one synth row is orphaned in PROVING when the
      // second hits `LocalProvingInFlight`.
      if (inFlightAttemptRef.current !== null) {
        return
      }
      setLinkAmount(amount)
      setErrorMessage("")

      // claim an attempt token BEFORE any
      // await so a Back tap during the pre-mint window can invalidate this
      // attempt and bail before the wallet is touched. Flip linkStep to
      // "sending" synchronously so the Cancel affordance is wired up via
      // the requestLocalCancel path even before ids are minted.
      const attemptId = Symbol("paylink-create")
      inFlightAttemptRef.current = attemptId
      setLinkStep("sending")

      try {
        const usdcAsset = assets?.find((a) => a.symbol === "USDC")
        if (!usdcAsset) {
          console.log("[SendFundsLink] ERROR: USDC not found in assets")
          setErrorMessage("USDC token not found")
          setLinkStep("amount")
          inFlightAttemptRef.current = null
          return
        }

        if (!paylinkService) {
          setErrorMessage("Payment service not initialized")
          setLinkStep("amount")
          inFlightAttemptRef.current = null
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
          setErrorMessage(
            mintErr instanceof Error ? mintErr.message : "Failed to start paylink",
          )
          setLinkStep("amount")
          inFlightAttemptRef.current = null
          return
        }

        // Codex MUST-FIX gate: if Back was tapped during the
        // `startTrackingTx` await, the attempt token has been invalidated.
        // Tear down the just-minted synth row and bail before the wallet
        // entrypoint so no orphan prove kicks off.
        if (inFlightAttemptRef.current !== attemptId) {
          txLifecycleService.completeTransaction(
            queueId,
            QueueStatus.CANCELLED,
            undefined,
            "Cancelled by user before submit",
          )
          return
        }

        const operationId = nextOperationId("paylink-create")
        paylinkIdsRef.current = { queueId, operationId }

        let result:
          | Awaited<ReturnType<typeof createDirectPaylink>>
          | Awaited<ReturnType<typeof createEmailPaylink>>
          | undefined

        // Round-6 (immediate-cancel-dismiss): per-attempt cancellation
        // predicate + terminalize callback. The front-core hooks
        // (`createDirectPaylink` / `createEmailPaylink`) forward
        // `isCancelled` to `PaylinkService.createPaylinkContract` and own
        // the synth-row CANCELLED writeback when the pre-dispatch gate
        // fires. The terminalize callback synchronously clears the create
        // refs so a follow-up Send tap is unblocked.
        const createOpts = {
          isCancelled: () => inFlightAttemptRef.current !== attemptId,
          onPreDispatchAbortTerminalized: () => {
            paylinkIdsRef.current = null
            inFlightAttemptRef.current = null
          },
        }
        if (!protectionEnabled) {
          // Direct paylink — no identity verification.
          result = await createDirectPaylink(
            { queueId, operationId },
            amount,
            expirationDays,
            usdcAsset,
            createOpts,
          )
        } else if (validationType === "email") {
          result = await createEmailPaylink(
            { queueId, operationId },
            amount,
            expirationDays,
            validationValue,
            usdcAsset,
            createOpts,
          )
        } else {
          console.log("[SendFundsLink] ERROR: unsupported validationType:", validationType)
          setErrorMessage(`${validationType} protection not yet supported`)
          setLinkStep("amount")
          // Clear in-flight + ids refs so the next Send tap isn't deadlocked
          // by the entry guard at handleSendTap.
          // The just-minted queueId never reached the wallet, so writing
          // CANCELLED keeps the synth row consistent with what actually
          // happened (no on-chain effect, user-facing cancel from the
          // unsupported-protection branch).
          txLifecycleService.completeTransaction(
            queueId,
            QueueStatus.CANCELLED,
            undefined,
            "Cancelled — unsupported protection type",
          )
          paylinkIdsRef.current = null
          inFlightAttemptRef.current = null
          return
        }

        if (!result?.success || !result.paymentLink) {
          // handleBack already wrote CANCELLED + the hook's onCleaningUp
          // returned the modal to "amount"; AbortError reaches us here as
          // `result.error === "AbortError"`. Don't override the
          // already-restored amount step with a redundant return-to-amount.
          if (result?.error === "AbortError") {
            return
          }
          // SubmittedPendingRecordPersistError path. The deploy tx is
          // on-chain — re-tapping Send would
          // double-escrow. Mirror the `'too-late'` UX from handleBack:
          // alert the user, dismiss to home, surface in Activity.
          if (result?.submittedTrackingFailed) {
            console.log(
              "[SendFundsLink] paylink submitted but tracking failed:",
              result.error,
            )
            paylinkIdsRef.current = null
            inFlightAttemptRef.current = null
            Alert.alert(
              "Paylink submitted",
              "Tx submitted on-chain but local tracking failed. View it in Activity to monitor or refund via grace period.",
            )
            onDone()
            return
          }
          const message = result?.error || "Failed to create paylink"
          console.log("[SendFundsLink] ERROR: paylink creation failed:", message)
          setErrorMessage(message)
          setLinkStep("amount")
          paylinkIdsRef.current = null
          // Clear the in-flight token so the next Send tap can pass the
          // entry guard. Without this, the modal
          // deadlocks on the second attempt after any non-Abort failure.
          inFlightAttemptRef.current = null
          return
        }

        // Auto-copy first so the link is in the paste-buffer even if the user
        // dismisses the success sheet immediately. Failure here is a hard
        // error — we don't want to surface a "success" surface without the
        // clipboard side of the contract honored.
        try {
          await Clipboard.setStringAsync(result.paymentLink)
        } catch (clipboardError) {
          console.log("[SendFundsLink] Clipboard write failed:", clipboardError)
          setErrorMessage("Failed to copy link")
          setLinkStep("amount")
          // Clear refs so the modal isn't deadlocked. The deploy tx
          // already succeeded; we keep the row in
          // its current pre-mining state (the polling loop will reconcile to
          // SUCCESS) and do NOT clear the row — only the local in-flight
          // bookkeeping refs.
          paylinkIdsRef.current = null
          inFlightAttemptRef.current = null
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
          ),
        )
        // clear the cancel-routing ids on success — there's no longer
        // a row to cancel, and a stale ref leaking to the next paylink-
        // create attempt would write CANCELLED to the wrong queueId.
        paylinkIdsRef.current = null
        inFlightAttemptRef.current = null
        setLinkStep("success")

        // gate the recipient notification on the row reaching SUCCESS.
        // `wallet.sendTx({ wait: NO_WAIT })` returns
        // post-submit but pre-mine, so a synchronous email here would notify
        // the recipient about a paylink that a later cancel race could
        // invalidate. `scheduleEmailNotificationOnSuccess` subscribes to the
        // row's terminal state and only fires on SUCCESS — never on
        // CANCELLED/FAILED/REPLACED.
        if (
          protectionEnabled &&
          validationType === "email" &&
          result.txHash &&
          result.queueId
        ) {
          scheduleEmailNotificationOnSuccess(
            result.queueId,
            validationValue,
            result.paymentLink,
            result.txHash,
            "",
          )
        }
      } catch (error) {
        // AbortError early-return. handleBack already wrote CANCELLED
        // and the hook's onCleaningUp already returned linkStep to "amount";
        // falling through would clobber error/state cleanup with a redundant
        // "amount" set after BB native finishes draining.
        const isAbort =
          error instanceof Error &&
          (error.name === "AbortError" || error.message === "AbortError")
        if (isAbort) {
          return
        }
        console.log("[SendFundsLink] CATCH error:", error)
        setErrorMessage(error instanceof Error ? error.message : "Unknown error")
        setLinkStep("amount")
        paylinkIdsRef.current = null
        inFlightAttemptRef.current = null
      }
    },
    [
      createEmailPaylink,
      createDirectPaylink,
      scheduleEmailNotificationOnSuccess,
      assets,
      successDetailFor,
      paylinkService,
      onDone,
    ],
  )

  // ─── Lazy-start: speculative paylink create (direct + email) ─────────────
  //
  // The native confirm sheet's `.onAppear` fires `onConfirmMount(draft)`; we
  // speculatively start `createDirectPaylink` / `createEmailPaylink` behind
  // `wallet.sendTx`'s confirmGate so sim + TEE finalize overlap the user's
  // dwell. "Create & Copy" (`onSendTap` → handleSendTap) resolves the gate;
  // X/swipe-dismiss (`onConfirmDismiss`) abandons the matching attempt. Direct
  // and email-protected paylinks lazy-start; X/Twitter protection stays on the
  // eager "not yet supported" path. See DESIGN.md §3.7.

  // Idempotent, per-attempt CANCELLED write. The row exists once
  // `startTrackingTx` mints the queueId (mirrors the eager resume-check).
  const cancelAttemptRow = useCallback((attempt: LazyPaylinkAttempt) => {
    if (attempt.rowCancelled || !attempt.queueId) return
    attempt.rowCancelled = true
    TxLifecycleService.getInstance().completeTransaction(
      attempt.queueId,
      QueueStatus.CANCELLED,
      undefined,
      "Cancelled by user before submit",
    )
  }, [])

  // Abandon a specific attempt: idempotent + confirmed-safe (a TTL firing
  // after confirm must NOT cancel a confirmed paylink — Codex round-6).
  const abandonAttempt = useCallback(
    (attempt: LazyPaylinkAttempt) => {
      if (attempt.confirmed || attempt.abandoned) return
      attempt.abandoned = true
      if (attempt.ttlTimer) {
        clearTimeout(attempt.ttlTimer)
        attempt.ttlTimer = null
      }
      attempt.gate.reject(makeAbortError())
      if (attempt.rowPersisted) cancelAttemptRow(attempt)
      // Drop the post-confirm cancel route if it pointed at this attempt.
      if (attempt.queueId && paylinkIdsRef.current?.queueId === attempt.queueId) {
        paylinkIdsRef.current = null
      }
    },
    [cancelAttemptRow],
  )

  const handleConfirmMount = useCallback(
    (event: {
      nativeEvent: {
        amount: string
        expirationDays: number
        protectionEnabled: boolean
        validationType: string
        validationValue: string
      }
    }) => {
      const { amount, expirationDays, protectionEnabled, validationType, validationValue } =
        event.nativeEvent
      // Direct + email lazy-start; X/Twitter protection stays eager (the eager
      // path surfaces "not yet supported"). Narrow, don't drop, the guard.
      if (protectionEnabled && validationType !== "email") return
      const fp = paylinkFingerprint(
        amount,
        expirationDays,
        protectionEnabled,
        validationType,
        validationValue,
      )
      const prev = currentAttemptRef.current
      // Already armed (live, not yet confirmed) for this exact input → no-op
      // (re-presentation churn). A confirmed/abandoned prev falls through so a
      // fresh sheet re-arms.
      if (prev && !prev.abandoned && !prev.confirmed && prev.fingerprint === fp) return
      // Single-flight: abandon a stale live attempt before arming a new one.
      if (prev && !prev.abandoned && !prev.confirmed) abandonAttempt(prev)
      // Don't speculate while an eager create is in flight.
      if (inFlightAttemptRef.current !== null) return
      const usdcAsset = assets?.find((a) => a.symbol === "USDC")
      if (!usdcAsset || !paylinkService) return

      // Create the attempt SYNCHRONOUSLY (with its gate) so a Confirm tap that
      // beats the async queueId mint still resolves THIS attempt's gate.
      const gate = makeDeferred<void>()
      // Mark the gate's rejection handled now — it may reject (abandon) before
      // `createDirectPaylink` attaches its `await` during the async mint, which
      // would otherwise surface as an unhandled rejection. The real consumer
      // still re-awaits and sees the rejection (Codex impl-review must-fix).
      gate.promise.catch(() => {})
      const attempt: LazyPaylinkAttempt = {
        queueId: "",
        operationId: "",
        fingerprint: fp,
        gate,
        rowPersisted: false,
        rowCancelled: false,
        abandoned: false,
        confirmed: false,
        cancelRequested: false,
        ttlTimer: null,
      }
      currentAttemptRef.current = attempt
      attempt.ttlTimer = setTimeout(() => abandonAttempt(attempt), LAZY_PREPARE_TTL_MS)
      lazyLog("prepare start paylink fp=" + fp)

      void (async () => {
        const txLifecycleService = TxLifecycleService.getInstance()
        let queueId: string
        try {
          queueId = await txLifecycleService.startTrackingTx(
            PaylinkActionEnum.PAY,
            240000,
            paylinkService,
          )
        } catch (mintErr) {
          lazyLog("prepare paylink startTrackingTx failed: " + String(mintErr))
          if (currentAttemptRef.current === attempt) currentAttemptRef.current = null
          if (attempt.ttlTimer) clearTimeout(attempt.ttlTimer)
          return
        }
        // The queueId now references a cancellable row — anchor ownership here.
        attempt.queueId = queueId
        // Abandoned during the queueId mint → `createDirectPaylink` was never
        // called, so `recordPreSubmitPaylinkRow` never created a synth row;
        // there is nothing to cancel. The cancellable entity is the ROW, not
        // the queueId — `completeTransaction` no-ops on a non-existent row
        // (Codex impl-review must-fix). `rowPersisted` stays false until
        // `onRowPersisted`.
        if (attempt.abandoned) return
        const operationId = nextOperationId("paylink-create")
        attempt.operationId = operationId
        // Post-confirm cancel route: `handleBack` reads `paylinkIdsRef` during
        // the "sending" step to delegate to `inFlowCancel.cancel()`. Inert
        // until the user confirms (linkStep is not "sending" while speculative).
        paylinkIdsRef.current = { queueId, operationId }

        // Lazy opts are flavor-agnostic; only the create fn + its positional
        // args differ — email takes the recipient `validationValue` before the
        // asset. Assign to one `resultP` so the continuation below is shared.
        const lazyOpts = {
          confirmGate: gate.promise,
          // Post-confirm cancel: a Back during the pre-prove window sets
          // `cancelRequested`; the SDK pre-dispatch gates then abort the run
          // (writes CANCELLED via the marked-abort catch) before it submits.
          // False throughout the speculative phase (only handleBack sets it,
          // and only while linkStep === "sending").
          isCancelled: () => attempt.cancelRequested,
          // Row-persist boundary: `recordPreSubmitPaylinkRow` created the
          // synth row. Anchor cancel-ownership HERE — NOT at startTrackingTx
          // (whose queueId has no row yet).
          onRowPersisted: () => {
            attempt.rowPersisted = true
            if (attempt.abandoned) cancelAttemptRow(attempt)
          },
        }
        const resultP =
          protectionEnabled && validationType === "email"
            ? createEmailPaylink(
                { queueId, operationId },
                amount,
                expirationDays,
                validationValue,
                usdcAsset,
                lazyOpts,
              )
            : createDirectPaylink(
                { queueId, operationId },
                amount,
                expirationDays,
                usdcAsset,
                lazyOpts,
              )

        // Detached per-attempt continuation: run the post-result UI only if
        // the attempt wasn't abandoned (Codex round-5). On confirm the gate
        // resolves, createDirectPaylink proceeds, and this fires the success
        // path; on abandon the gate rejects and we skip.
        resultP
          .then(async (result) => {
            if (attempt.abandoned) return
            if (!result?.success || !result.paymentLink) {
              if (result?.error === "AbortError") {
                // Cancelled via the pre-dispatch gate (cancelRequested) — the
                // row was terminalized by the marked-abort catch in front-core.
                // Reset the UI ourselves: for the 'no-active-prove' window the
                // hook's onCleaningUp doesn't fire (idempotent with it
                // otherwise), so without this linkStep is stuck on "sending".
                paylinkIdsRef.current = null
                setLinkStep("amount")
                return
              }
              if (result?.submittedTrackingFailed) {
                Alert.alert(
                  "Paylink submitted",
                  "Tx submitted on-chain but local tracking failed. View it in Activity to monitor or refund via grace period.",
                )
                paylinkIdsRef.current = null
                onDone()
                return
              }
              paylinkIdsRef.current = null
              setErrorMessage(result?.error || "Failed to create paylink")
              setLinkStep("amount")
              return
            }
            try {
              await Clipboard.setStringAsync(result.paymentLink)
            } catch (clipboardError) {
              lazyLog("lazy clipboard write failed: " + String(clipboardError))
              paylinkIdsRef.current = null
              setErrorMessage("Failed to copy link")
              setLinkStep("amount")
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
              ),
            )
            paylinkIdsRef.current = null
            setLinkStep("success")
            // Lazy-confirmed email paylink: gate the recipient notification on
            // the row reaching SUCCESS (mirrors the eager handleSendTap branch).
            // NO_WAIT submit returns pre-mine, so a synchronous email could
            // notify about a paylink a later cancel race invalidates; the
            // schedule only fires on terminal SUCCESS. The eager fast-path
            // (TTL-expired / no live attempt) still notifies via handleSendTap.
            if (
              protectionEnabled &&
              validationType === "email" &&
              result.txHash &&
              result.queueId
            ) {
              scheduleEmailNotificationOnSuccess(
                result.queueId,
                validationValue,
                result.paymentLink,
                result.txHash,
                "",
              )
            }
          })
          .catch((err) => {
            if (attempt.abandoned) return
            const isAbort =
              err instanceof Error && (err.name === "AbortError" || err.message === "AbortError")
            if (isAbort) return
            console.log("[SendFundsLink] lazy create error:", err)
            paylinkIdsRef.current = null
            setErrorMessage(err instanceof Error ? err.message : "Unknown error")
            setLinkStep("amount")
          })
      })()
    },
    [
      abandonAttempt,
      cancelAttemptRow,
      assets,
      paylinkService,
      createDirectPaylink,
      createEmailPaylink,
      scheduleEmailNotificationOnSuccess,
      successDetailFor,
      onDone,
    ],
  )

  const handleConfirmDismiss = useCallback(
    (event: {
      nativeEvent: {
        amount: string
        expirationDays: number
        protectionEnabled: boolean
        validationType: string
        validationValue: string
      }
    }) => {
      const { amount, expirationDays, protectionEnabled, validationType, validationValue } =
        event.nativeEvent
      const fp = paylinkFingerprint(
        amount,
        expirationDays,
        protectionEnabled,
        validationType,
        validationValue,
      )
      // Fingerprint-match the dismiss to its attempt — a stale/out-of-order
      // dismiss must not abandon a newer attempt (Codex round-5).
      const a = currentAttemptRef.current
      if (a && a.fingerprint === fp && !a.confirmed) {
        lazyLog("dismiss paylink fp=" + fp)
        abandonAttempt(a)
      }
    },
    [abandonAttempt],
  )

  // Lazy-start: promptly abandon a live speculative attempt when the flow is
  // dismissed (visible → false) or the component unmounts — TTL is the
  // backstop. Confirmed attempts are left alone (their continuation owns the
  // result); a missing native `onConfirmDismiss` (e.g. full-modal close) is
  // covered here.
  useEffect(() => {
    if (visible) return
    const a = currentAttemptRef.current
    if (a && !a.abandoned && !a.confirmed) abandonAttempt(a)
  }, [visible, abandonAttempt])

  useEffect(() => {
    return () => {
      const a = currentAttemptRef.current
      if (a && !a.abandoned && !a.confirmed) abandonAttempt(a)
    }
  }, [abandonAttempt])

  const handleCopyLink = useCallback(async () => {
    if (paylinkUrl) {
      try {
        await Clipboard.setStringAsync(paylinkUrl)
      } catch (e) {
        console.log("[SendFundsLink] Clipboard.setStringAsync failed:", e)
      }
    }
  }, [paylinkUrl])

  const handleShareLink = useCallback(async () => {
    if (paylinkUrl) {
      await Share.share({ url: paylinkUrl })
    }
  }, [paylinkUrl])

  // refund trigger from the success sheet's "Cancel
  // paylink" CTA. Routes through the cancel-orchestrator pattern (the
  // second `useInFlowCancel` mount above) so the user can abort the refund
  // prove via the dedicated Cancel button rendered on the `"refunding"`
  // step. Mirrors `handleSendTap`'s Symbol-guarded pre-mint + SDK dispatch.
  const handleCancelPaylink = useCallback(async () => {
    if (!paylinkParamsRef.current) {
      onDone()
      return
    }

    // synchronous double-tap guard (mirror handleSendTap:291-293).
    if (refundInFlightAttemptRef.current !== null) {
      return
    }
    const paylinkParams = paylinkParamsRef.current
    setErrorMessage("")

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
      // Refund with gracePeriod = true (we just created it, claim window
      // hasn't opened). The hook owns `kind: "paylink-refund"` internally;
      // we forward the cancel predicate + the pre-dispatch terminalize
      // callback so an in-flow Cancel during the SDK pre-leaf
      // (`consumeNote`) window is observed at all three layers.
      if (paylinkParams.paylinkType === "paylinkDirect") {
        const result = await refundDirectPaylink(ids, paylinkParams, true, {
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
      const result = await refundPayment(ids, paylinkParams, true, {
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
        error instanceof Error &&
        (error.name === "AbortError" || error.message === "AbortError")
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
      Alert.alert(
        "Refund failed",
        error instanceof Error ? error.message : "Unknown error",
      )
    }
  }, [
    refundPayment,
    refundDirectPaylink,
    paylinkService,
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
    // paylink-create cancel during the sending step
    // delegates to the shared `useInFlowCancel` hook. Wrapper-layer
    // concerns stay here:
    //   - The `linkStep === "sending"` outer guard (Cancel only meaningful
    //     during sending; outside it, fall through to the normal Back).
    //   - The pre-mint guard for the `startTrackingTx` await window
    //     (paylink-create-specific — handleSendTap awaits startTrackingTx
    //     before minting paylinkIdsRef; a Back tap during that await
    //     invalidates inFlightAttemptRef so handleSendTap bails when the
    //     await resolves, and we tear down the just-minted row from there).
    if (linkStep === "sending") {
      // Lazy confirmed attempt: request cancel on the attempt so the SDK
      // pre-dispatch gates abort it (covers the window before the wallet
      // registers a prove context, where requestLocalCancel no-ops); the
      // attempt's `isCancelled` reads this. inFlowCancel.cancel() below covers
      // the prove window once paylinkIdsRef is set.
      const lazyAttempt = currentAttemptRef.current
      if (lazyAttempt && lazyAttempt.confirmed && !lazyAttempt.abandoned) {
        lazyAttempt.cancelRequested = true
      }
      // Pre-mint window: paylinkIdsRef.current is null until startTrackingTx
      // resolves. Invalidate the attempt token so handleSendTap bails;
      // do NOT call the hook's cancel (it would fire requestLocalCancel
      // for an active prove that isn't ours yet — though this is a no-op,
      // staying out of that path keeps the intent crisp).
      if (!paylinkIdsRef.current) {
        inFlightAttemptRef.current = null
        setLinkStep("amount")
        return
      }
      inFlowCancel.cancel()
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
  }, [linkStep, inFlowCancel, inFlowCancelRefund, onBack])

  return (
    <NativeSendFundsLinkView
      style={[StyleSheet.absoluteFill, { zIndex: 1 }]}
      pointerEvents={visible ? "auto" : "none"}
      visible={visible}
      step={linkStep}
      amount={linkAmount}
      provingStage={provingStage}
      provingElapsed={provingElapsed}
      paylinkUrl={paylinkUrl}
      createdTimestamp={createdTimestamp}
      errorMessage={errorMessage}
      senderName={senderName}
      senderHandle={senderHandle}
      balance={balance}
      successDetail={successDetail}
      onBack={handleBack}
      onSendTap={handleSendTap}
      onConfirmMount={handleConfirmMount}
      onConfirmDismiss={handleConfirmDismiss}
      onCopyLink={handleCopyLink}
      onShareLink={handleShareLink}
      onCancelPaylink={handleCancelPaylink}
      onRefundCancel={handleRefundCancel}
      onDone={onDone}
    />
  )
}
