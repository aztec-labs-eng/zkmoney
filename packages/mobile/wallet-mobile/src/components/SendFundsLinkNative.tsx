import React, { useState, useCallback, useEffect, useMemo, useRef } from "react"
import { StyleSheet, Share, Alert } from "react-native"
import * as Clipboard from "expo-clipboard"
import {
  NativeSendFundsLinkView,
  type NativeSendFundsLinkSuccessDetail,
} from "../../modules/native-ui"
import { ProvingStage, provingProgress } from "@obsidion/proving-progress"
import {
  TransactionService,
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
  type PaylinkParams,
} from "@obsidion/sdk"
import { useSenderIdentity } from "../profile/useSenderIdentity"
import { useInFlowCancel } from "../hooks/useInFlowCancel"

// "intro" → "amount" → "confirm" → "sending" → "cleaning-up" → "success".
// "share" is the legacy step (no longer entered on the happy path; the
// underlying Swift case is kept as dead code for follow-up cleanup per plan
// docs/plans/2026-04-25-003-feat-mobile-paylink-create-redesign-plan.md).
//
// U3 cancel-refactor: `"cleaning-up"` is the post-abort intermediate state.
// After a successful CANCELLED writeback, the modal sits here while BB
// native drains the discarded prove; once `operation-context-change` fires
// with `context: undefined`, we transition back to `"amount"` with the
// user's input fields preserved.
//
// U6 cancel-refactor: `"refunding"` and `"refund-cleaning-up"` are the
// post-mine refund flow's analogs. After "Cancel paylink" on the success
// sheet triggers a refund, the modal sits in `"refunding"` during the
// refund prove (its own Cancel button is wired to the second
// `useInFlowCancel` mount, kind: `"paylink-refund"`). Abort transitions to
// `"refund-cleaning-up"` while BB drains, then returns to `"success"`.
type SendLinkStep =
  | "intro"
  | "amount"
  | "confirm"
  | "sending"
  | "cleaning-up"
  | "success"
  | "share"
  | "refunding"
  | "refund-cleaning-up"

interface SendFundsLinkNativeProps {
  visible: boolean
  onBack: () => void
  onDone: () => void
}

export function SendFundsLinkNative({ visible, onBack, onDone }: SendFundsLinkNativeProps) {
  const [linkStep, setLinkStep] = useState<SendLinkStep>("intro")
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
  const linkStepRef = useRef<SendLinkStep>("intro")
  // U3 cancel-refactor: capture the queueId + operationId minted at the top
  // of `handleSendTap` so a Back tap during "sending" can route the
  // `cancelPreSubmitByQueueId` writeback to the right synth row, and the
  // `cancelled-local` terminal-state emit carries the matching operationId.
  const paylinkIdsRef = useRef<{ queueId: string; operationId: string } | null>(null)
  // U3 round-1 MUST-FIX (Codex): attempt-token guard. handleSendTap awaits
  // `startTrackingTx` BEFORE minting paylink ids; if the user taps Back
  // during that await, handleBack invalidates this token. When the await
  // resolves, handleSendTap detects the invalidation, completes the just-
  // minted synth row as CANCELLED, and bails before invoking the wallet —
  // closes the orphan-prove window the caller-pre-mint refactor opened.
  const inFlightAttemptRef = useRef<symbol | null>(null)
  // U6 cancel-refactor: refund-flow analogs of the create-flow refs above.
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
  const { name: senderName, handle: senderHandle } = useSenderIdentity()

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
  // U6 cancel-refactor: the four refund refs (`refundIdsRef`,
  // `refundInFlightAttemptRef`, `refundCancelRequestedRef`,
  // `refundAwaitingPreDispatchAbortRef`) are also protected during the
  // refund steps so a transient hide during refund prove / cancel doesn't
  // drop the state the cancel orchestrator and the SDK-layer `isCancelled`
  // gate need.
  useEffect(() => {
    if (!visible) {
      setLinkStep("intro")
      setLinkAmount("")
      setProvingStage("")
      setProvingElapsed(0)
      setErrorMessage("")
      // Three independent protection windows. The two ref sets are
      // orthogonal — each is protected only by its own step values, not
      // by the union, so coupling them via `&&` would preserve stale
      // state. The success-screen state (paylinkUrl, createdTimestamp,
      // successDetail, and the paylinkParamsRef the refund flow reads
      // from) is preserved through BOTH create-protected AND refund-
      // protected windows so refund can complete or return to the
      // success screen with intact data.
      const isCreateProtected =
        linkStepRef.current === "sending" || linkStepRef.current === "cleaning-up"
      const isRefundProtected =
        linkStepRef.current === "refunding" || linkStepRef.current === "refund-cleaning-up"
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
      if (provingTimerRef.current) clearInterval(provingTimerRef.current)
    }
  }, [onDone])

  // U1 cancel-refactor: shared cancel state machine + double-tap latch.
  // The hook owns synchronous-before-async ordering, the writeback-failure
  // auto-reset of the latch, and the 4-branch state machine. Per-flow
  // wrapper concerns (the pre-mint guard at lines 545-549, the
  // step !== "sending" outer guard) stay at the call site below.
  const inFlowCancel = useInFlowCancel({
    wallet: obsidionWallet ?? undefined,
    kind: "paylink-create",
    getIds: useCallback(() => paylinkIdsRef.current, []),
    onCleaningUp: useCallback(() => {
      setLinkStep("cleaning-up")
    }, []),
    onTooLate: useCallback(() => {
      Alert.alert("Paylink submitted", "Paylink already submitted — view it in Activity")
      onDone()
    }, [onDone]),
    onWritebackFailed: useCallback((err) => {
      // Reliability round-1 SHOULD-FIX: writeback failed but the wallet's
      // BB native is still draining the aborted prove. Stay in cleaning-up
      // (the hook's auto-reset of the latch lets a fresh cancel re-fire);
      // surface the failure inline. The cleaning-up release effect
      // navigates back when the operation context clears.
      console.warn(
        "[SendFundsLink] cancelPreSubmitByQueueId failed; staying in cleaning-up:",
        err,
      )
      setErrorMessage(
        `Cancel failed: ${err instanceof Error ? err.message : "unknown error"}`,
      )
    }, []),
  })

  // U6 cancel-refactor: hook callback fired after the SDK pre-dispatch
  // abort path terminalizes the refund synth row. Returns the user to the
  // success screen (the source of the refund trigger) and clears all
  // refund-flow refs. Mirrors the claim version in ClaimPaylinkNative.
  const onRefundPreDispatchAbortTerminalized = useCallback(() => {
    refundAwaitingPreDispatchAbortRef.current = false
    refundIdsRef.current = null
    refundInFlightAttemptRef.current = null
    refundCancelRequestedRef.current = false
    setLinkStep("success")
  }, [])

  // U6 cancel-refactor: second `useInFlowCancel` mount. Two mounts is the
  // only mechanically correct option — `kind` is captured at mount via
  // closure inside the hook, so a single instance with kind-switching is
  // not viable. Separate refs, separate callbacks, separate latch from the
  // create-flow mount above.
  const inFlowCancelRefund = useInFlowCancel({
    wallet: obsidionWallet ?? undefined,
    kind: "paylink-refund",
    getIds: useCallback(() => refundIdsRef.current, []),
    onCleaningUp: useCallback(() => {
      // `onCleaningUp` fires exclusively for the `'aborted-local'` (wallet-
      // layer) path. The pre-dispatch flag is set by `handleBack` /
      // `handleRefundCancel` before we know which path the cancel will take;
      // clear it here so the operation-context-change release effect can
      // release once BB native drains. The SDK pre-dispatch path uses
      // `onPreDispatchAbortTerminalized` which already clears the flag.
      refundAwaitingPreDispatchAbortRef.current = false
      setLinkStep("refund-cleaning-up")
    }, []),
    onTooLate: useCallback(() => {
      Alert.alert("Refund submitted", "Refund already submitted — view it in Activity")
      onDone()
    }, [onDone]),
    onWritebackFailed: useCallback((err) => {
      // Refund analog of the create-flow's writeback-failed handler.
      // Surface the failure inline; the user can retry via the refund-
      // cleaning-up render's Retry CTA which routes to
      // `inFlowCancelRefund.retryWriteback`.
      console.warn(
        "[SendFundsLink] refund cancelPreSubmitByQueueId failed; staying in refund-cleaning-up:",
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

  // U6: synchronous predicate threaded into the refund hook's `isCancelled`
  // opts. A Back / Cancel tap during the pre-`consumeNote` await flips this
  // to true so both the hook's pre-dispatch gate AND the SDK-layer
  // `isCancelled` gate observe the cancellation request.
  const refundIsCancelled = useCallback(() => refundCancelRequestedRef.current, [])

  // U3 cancel-refactor: release the cleaning-up state once BB native drains.
  // Mirrors `usePaymentFlow`'s U1 pattern + `useWithdrawFlow`'s U2 effect.
  useEffect(() => {
    if (linkStep !== "cleaning-up") return
    const releaseToAmount = () => {
      paylinkIdsRef.current = null
      inFlightAttemptRef.current = null
      // Release the hook's double-tap latch so a fresh cancel attempt
      // (after the user re-enters and taps Cancel again) can re-acquire it.
      inFlowCancel.resetCancelLatch()
      setLinkStep("amount")
    }
    if (provingProgress.getCurrentOperationContext() === undefined) {
      releaseToAmount()
      return
    }
    const handleContextChange = (ev: { context: unknown }) => {
      if (ev.context === undefined) {
        releaseToAmount()
      }
    }
    provingProgress.on("operation-context-change", handleContextChange)
    return () => {
      provingProgress.off("operation-context-change", handleContextChange)
    }
  }, [linkStep, inFlowCancel])

  // U6 cancel-refactor: release effect #1 (refund) — drop the refund
  // hook's double-tap latch whenever step is not `"refund-cleaning-up"`.
  // Without this, the latch persists across returns to "success" and the
  // next refund cancel attempt is suppressed.
  useEffect(() => {
    if (linkStep !== "refund-cleaning-up") {
      inFlowCancelRefund.resetCancelLatch()
    }
  }, [linkStep, inFlowCancelRefund])

  // U6 cancel-refactor: release effect #2 (refund) — operation-context-
  // change subscription that releases `"refund-cleaning-up"` back to
  // `"success"` once BB native finishes draining the aborted prove.
  // Mirrors ClaimPaylinkNative.tsx's U5 release effect with the same
  // `awaitingPreDispatchAbortRef` guard for the SDK pre-dispatch window
  // (`withProvingScope` never opened, so the context is already undefined).
  useEffect(() => {
    if (linkStep !== "refund-cleaning-up") return
    const releaseToSuccess = () => {
      refundIdsRef.current = null
      refundInFlightAttemptRef.current = null
      refundCancelRequestedRef.current = false
      setLinkStep("success")
    }
    const tryRelease = () => {
      if (refundAwaitingPreDispatchAbortRef.current) return
      releaseToSuccess()
    }
    if (provingProgress.getCurrentOperationContext() === undefined) {
      tryRelease()
      if (linkStepRef.current !== "refund-cleaning-up") return
    }
    const handleContextChange = (ev: { context: unknown }) => {
      if (ev.context === undefined) tryRelease()
    }
    provingProgress.on("operation-context-change", handleContextChange)
    return () => {
      provingProgress.off("operation-context-change", handleContextChange)
    }
  }, [linkStep])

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
      // Adversarial round-1 HIGH (Codex/adversarial): synchronous double-
      // tap guard mirroring `usePaymentFlow.handleConfirmSend`'s
      // `confirmInFlightRef` pattern. Without this, two rapid taps both
      // pass the entry, mint two queueIds via `startTrackingTx`, race to
      // call the wallet, and one synth row is orphaned in PROVING when
      // the second hits `LocalProvingInFlight`.
      if (inFlightAttemptRef.current !== null) {
        return
      }
      const { amount, expirationDays, protectionEnabled, validationType, validationValue } =
        event.nativeEvent
      setLinkAmount(amount)
      setErrorMessage("")

      // U3 round-1 MUST-FIX (Codex): claim an attempt token BEFORE any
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
        const transactionService = TransactionService.getInstance()
        let queueId: string
        try {
          queueId = await transactionService.startTrackingTx(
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
          transactionService.completeTransaction(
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

        if (!protectionEnabled) {
          // Direct paylink — no identity verification.
          result = await createDirectPaylink(
            { queueId, operationId },
            amount,
            expirationDays,
            usdcAsset,
          )
        } else if (validationType === "email") {
          result = await createEmailPaylink(
            { queueId, operationId },
            amount,
            expirationDays,
            validationValue,
            usdcAsset,
          )
        } else {
          console.log("[SendFundsLink] ERROR: unsupported validationType:", validationType)
          setErrorMessage(`${validationType} protection not yet supported`)
          setLinkStep("amount")
          // Codex round-4 SHOULD-FIX: clear in-flight + ids refs so the next
          // Send tap isn't deadlocked by the entry guard at handleSendTap.
          // The just-minted queueId never reached the wallet, so writing
          // CANCELLED keeps the synth row consistent with what actually
          // happened (no on-chain effect, user-facing cancel from the
          // unsupported-protection branch).
          transactionService.completeTransaction(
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
          // U3: handleBack already wrote CANCELLED + put the modal in
          // cleaning-up; AbortError reaches us here as `result.error ===
          // "AbortError"`. Don't override the cleaning-up state with
          // a return-to-amount.
          if (result?.error === "AbortError") {
            return
          }
          // Codex round-5 SHOULD-FIX: SubmittedPendingRecordPersistError
          // path. The deploy tx is on-chain — re-tapping Send would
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
          // Codex round-4 SHOULD-FIX: clear the in-flight token so the next
          // Send tap can pass the entry guard. Without this, the modal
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
          // Codex round-4 SHOULD-FIX: clear refs so the modal isn't
          // deadlocked. The deploy tx already succeeded; we keep the row in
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
        // U3: clear the cancel-routing ids on success — there's no longer
        // a row to cancel, and a stale ref leaking to the next paylink-
        // create attempt would write CANCELLED to the wrong queueId.
        paylinkIdsRef.current = null
        inFlightAttemptRef.current = null
        setLinkStep("success")

        // Codex round-3 MUST-FIX (U2): gate the recipient notification on the
        // row reaching SUCCESS. `wallet.sendTx({ wait: NO_WAIT })` returns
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
        // U3: AbortError early-return. handleBack already wrote CANCELLED
        // and set linkStep = "cleaning-up"; falling through would override
        // it with "amount" before BB native finished draining.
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

  // U6 cancel-refactor: refund trigger from the success sheet's "Cancel
  // paylink" CTA. Routes through the cancel-orchestrator pattern (the
  // second `useInFlowCancel` mount above) so the user can abort the refund
  // prove via the dedicated Cancel button rendered on the `"refunding"`
  // step. Mirrors `handleSendTap`'s Symbol-guarded pre-mint + SDK dispatch.
  const handleCancelPaylink = useCallback(async () => {
    if (!paylinkParamsRef.current) {
      onDone()
      return
    }

    // U6: synchronous double-tap guard (mirror handleSendTap:291-293).
    if (refundInFlightAttemptRef.current !== null) {
      return
    }
    const paylinkParams = paylinkParamsRef.current
    setErrorMessage("")

    // U6: mint per-attempt Symbol synchronously at function entry; reset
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
    const transactionService = TransactionService.getInstance()
    let queueId: string
    try {
      queueId = await transactionService.startTrackingTx(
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
      transactionService.completeTransaction(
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
          refundIdsRef.current = null
          refundInFlightAttemptRef.current = null
          refundCancelRequestedRef.current = false
          onDone()
          return
        }
        if (result.error === "AbortError") {
          // handleBack / handleRefundCancel already wrote CANCELLED (or
          // `onPreDispatchAbortTerminalized` did); don't override the
          // refund-cleaning-up / success state from here.
          return
        }
        if (result.error && result.error.startsWith("Submitted; tracking failed")) {
          // SubmittedPendingRecordPersistError: tx is on-chain but local
          // tracking failed. Mirror the `'too-late'` UX — surface in
          // Activity, dismiss the success sheet.
          refundIdsRef.current = null
          refundInFlightAttemptRef.current = null
          refundCancelRequestedRef.current = false
          Alert.alert(
            "Refund submitted",
            "Tx submitted on-chain but local tracking failed. View it in Activity to monitor.",
          )
          onDone()
          return
        }
        // Genuine refund failure.
        refundIdsRef.current = null
        refundInFlightAttemptRef.current = null
        refundCancelRequestedRef.current = false
        setLinkStep("success")
        Alert.alert("Refund failed", result.error ?? "Failed to refund paylink")
        return
      }
      const result = await refundPayment(ids, paylinkParams, true, {
        isCancelled: refundIsCancelled,
        onPreDispatchAbortTerminalized: onRefundPreDispatchAbortTerminalized,
      })
      if (result.success) {
        refundIdsRef.current = null
        refundInFlightAttemptRef.current = null
        refundCancelRequestedRef.current = false
        onDone()
        return
      }
      if (result.error === "AbortError") {
        return
      }
      if (result.error && result.error.startsWith("Submitted; tracking failed")) {
        refundIdsRef.current = null
        refundInFlightAttemptRef.current = null
        refundCancelRequestedRef.current = false
        Alert.alert(
          "Refund submitted",
          "Tx submitted on-chain but local tracking failed. View it in Activity to monitor.",
        )
        onDone()
        return
      }
      refundIdsRef.current = null
      refundInFlightAttemptRef.current = null
      refundCancelRequestedRef.current = false
      setLinkStep("success")
      Alert.alert("Refund failed", result.error ?? "Failed to refund paylink")
    } catch (error) {
      const isAbort =
        error instanceof Error &&
        (error.name === "AbortError" || error.message === "AbortError")
      if (isAbort) return
      console.error("Failed to cancel paylink:", error)
      refundIdsRef.current = null
      refundInFlightAttemptRef.current = null
      refundCancelRequestedRef.current = false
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
  ])

  // U6 cancel-refactor: explicit Cancel-during-refund-prove affordance,
  // bound to the dedicated Cancel button in the `"refunding"` SwiftUI
  // render. Same body as `handleBack`'s refunding branch below.
  const handleRefundCancel = useCallback(() => {
    if (linkStep !== "refunding") return
    if (refundIdsRef.current !== null) {
      // Post-dispatch window — ids have landed; delegate to the hook.
      refundCancelRequestedRef.current = true
      refundAwaitingPreDispatchAbortRef.current = true
      setLinkStep("refund-cleaning-up")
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
    // U1 cancel-refactor: paylink-create cancel during the sending step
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
    // U6 cancel-refactor: refund-flow handleBack. Ids-first ordering
    // (mirror ClaimPaylinkNative's U5 pattern). The dedicated
    // `handleRefundCancel` covers the in-render Cancel button; this
    // handles the OS/nav Back during the same windows.
    if (linkStep === "refunding") {
      // (a) Post-dispatch window — ids have landed; delegate to the hook.
      if (refundIdsRef.current !== null) {
        refundCancelRequestedRef.current = true
        refundAwaitingPreDispatchAbortRef.current = true
        setLinkStep("refund-cleaning-up")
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
    if (linkStep === "refund-cleaning-up") {
      // Already cancelling — swallow further Back taps so the user can't
      // double-fire the latch (the hook latches anyway, but reflecting
      // this at the UI layer keeps intent crisp).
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
      onCopyLink={handleCopyLink}
      onShareLink={handleShareLink}
      onCancelPaylink={handleCancelPaylink}
      onRefundCancel={handleRefundCancel}
      onDone={onDone}
    />
  )
}
