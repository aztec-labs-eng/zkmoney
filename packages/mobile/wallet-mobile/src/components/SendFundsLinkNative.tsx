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
type SendLinkStep =
  | "intro"
  | "amount"
  | "confirm"
  | "sending"
  | "cleaning-up"
  | "success"
  | "share"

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
  useEffect(() => {
    if (!visible) {
      setLinkStep("intro")
      setLinkAmount("")
      setProvingStage("")
      setProvingElapsed(0)
      setPaylinkUrl("")
      setCreatedTimestamp("")
      setErrorMessage("")
      setSuccessDetail(undefined)
      if (linkStepRef.current !== "sending" && linkStepRef.current !== "cleaning-up") {
        paylinkParamsRef.current = null
        paylinkIdsRef.current = null
        inFlightAttemptRef.current = null
      }
    }
  }, [visible])

  // Listen to proving progress events
  useEffect(() => {
    const handleStageStart = ({ stage, startTime }: { stage: string; startTime: number }) => {
      setProvingStage(stage)
      provingStartRef.current = startTime
      setProvingElapsed(0)
      if (provingTimerRef.current) clearInterval(provingTimerRef.current)
      provingTimerRef.current = setInterval(() => {
        setProvingElapsed(Math.floor((Date.now() - provingStartRef.current) / 1000))
      }, 1000)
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
  }, [])

  // U3 cancel-refactor: release the cleaning-up state once BB native drains.
  // Mirrors `usePaymentFlow`'s U1 pattern + `useWithdrawFlow`'s U2 effect.
  useEffect(() => {
    if (linkStep !== "cleaning-up") return
    const releaseToAmount = () => {
      paylinkIdsRef.current = null
      inFlightAttemptRef.current = null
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

  const handleCancelPaylink = useCallback(async () => {
    if (!paylinkParamsRef.current) {
      onDone()
      return
    }

    try {
      // Refund with gracePeriod = true (we just created it, claim window hasn't opened)
      if (paylinkParamsRef.current.paylinkType === "paylinkDirect") {
        await refundDirectPaylink(paylinkParamsRef.current, true)
      } else {
        await refundPayment(paylinkParamsRef.current, true)
      }
    } catch (error) {
      console.error("Failed to cancel paylink:", error)
    }

    onDone()
  }, [refundPayment, refundDirectPaylink, onDone])

  const handleBack = useCallback(() => {
    // U3 cancel-refactor: paylink-create cancel during the sending step.
    // Calls `wallet.requestLocalCancel` (abort, not park). On
    // `'aborted-local'`, writes CANCELLED via the cross-store router
    // (paylink rows live in TransactionStorage; the queueId routes there)
    // and parks the modal in `cleaning-up` until BB drains, then returns
    // to amount with the user's input preserved. On `'too-late'`, the
    // paylink contract is being deployed on-chain — alert + dismiss to
    // home; corrupting the row to CANCELLED would lock funds.
    if (linkStep === "sending") {
      // Codex MUST-FIX gate: pre-mint window. linkStep flipped to "sending"
      // synchronously at handleSendTap entry, but `paylinkIdsRef.current`
      // is null until the `startTrackingTx` await resolves. Invalidate the
      // attempt token so handleSendTap bails when the await completes; do
      // NOT call `requestLocalCancel` (the wallet hasn't started a prove
      // yet) and do NOT touch storage (handleSendTap will tear down the
      // just-minted row when it sees the invalidated token).
      if (!paylinkIdsRef.current) {
        inFlightAttemptRef.current = null
        setLinkStep("amount")
        return
      }
      if (!obsidionWallet) {
        // Defensive: wallet missing. Nothing to abort; legacy no-op.
        return
      }
      const ids = paylinkIdsRef.current
      const result = obsidionWallet.requestLocalCancel()

      if (result.phase === "aborted-local") {
        // Reliability round-1 SHOULD-FIX: transition to `cleaning-up`
        // synchronously (BEFORE the async writeback) so a re-tap of the
        // Cancel button in the writeback gap is gated by `linkStep !==
        // "sending"` and the user can't fire a duplicate
        // `requestLocalCancel`.
        setLinkStep("cleaning-up")
        // Smoke-feedback round-3 SHOULD-FIX (Codex): emit the phased
        // terminal-state event SYNCHRONOUSLY so the wallet's outer-catch
        // emit (no phase) doesn't win the dedupe in
        // `provingProgress.emitTerminalState` and override our
        // `phase: "pre-submit"` shape that subscribers key on.
        provingProgress.emitTerminalState({
          state: "cancelled-local",
          kind: "paylink-create",
          operationId: ids.operationId,
          phase: "pre-submit",
        })
        const lifecycle = TxLifecycleService.getInstance()
        void lifecycle
          .cancelPreSubmitByQueueId(ids.queueId)
          .then(() => {
            // Already in `cleaning-up`; the operation-context-change
            // listener releases us back to amount when BB drains. Phased
            // terminal event already emitted synchronously above.
          })
          .catch((err) => {
            // Reliability round-1 SHOULD-FIX: writeback failed but the
            // wallet's BB native is still draining the aborted prove. Stay
            // in `cleaning-up` (not `amount`) so a re-tap of Send doesn't
            // throw `LocalProvingInFlight` while the prove drains. Surface
            // the failure inline; the cleaning-up release effect will
            // eventually navigate back when the operation context clears.
            console.warn(
              "[SendFundsLink] cancelPreSubmitByQueueId failed; staying in cleaning-up:",
              err,
            )
            setErrorMessage(
              `Cancel failed: ${err instanceof Error ? err.message : "unknown error"}`,
            )
          })
        return
      }

      if (result.phase === "too-late") {
        Alert.alert("Paylink submitted", "Paylink already submitted — view it in Activity")
        onDone()
        return
      }

      // 'no-active-prove' / 'suspended-no-op' → defensive no-op. The
      // create-paylink hook's own catch path will surface failure (e.g.
      // an early throw from startTrackingTx already wrote FAILED).
      return
    }
    onBack()
  }, [linkStep, obsidionWallet, onBack, onDone])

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
      onDone={onDone}
    />
  )
}
