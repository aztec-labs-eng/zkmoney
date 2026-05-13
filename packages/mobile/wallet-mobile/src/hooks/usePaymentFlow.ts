import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { Alert } from "react-native"
import {
  TransactionService,
  TransferBroadcaster,
  getEstTime,
  ASSET_CONSTANTS,
  type TagService,
  type Token as TokenSDK,
} from "@obsidion/front-core"
import { QueueStatus, ContractService } from "@obsidion/sdk"
import { ProvingStage, provingProgress } from "@obsidion/proving-progress"

import { SENDER_DISCOVERY_URL } from "../config"
import { announceTransfer } from "../utils/senderDiscovery"
import { XmtpClientManager } from "../backend/xmtp/XmtpClientManager"
import { createXmtpSenderAdapter } from "../backend/xmtp/XmtpSenderAdapter"
import {
  broadcastSendResult,
  type SendTokenResolvedPayload,
} from "../backend/xmtp/broadcastSendResult"
import type { SelectedContact } from "../utils/paymentsChat"
import type { PaymentRequest } from "../utils/requestStorage"

export type FlowStep = "amount" | "confirm" | "sending" | "success" | "failed"
export type FlowMode = "send" | "request"

interface AddOutgoingArgs {
  contactTag: string
  amount: number
  asset: string
}

// Loose-typed inputs that come from front-core hooks. We do not retype the
// full surface here — that's front-core's job — and the implementation only
// reads a few fields. Keep `any` so this hook tracks upstream changes without
// drift.
interface UsePaymentFlowArgs {
  obsidionAccount: { getAddress: () => unknown } | null | undefined
  usdcAsset: any
  tokenService: any
  sendToken: (
    token: TokenSDK,
    recipient: string,
    amount: string,
  ) => Promise<{ txHash: Promise<string>; txPromise: Promise<unknown> } | null | undefined>
  rollupAddress: string | null | undefined
  tagService: TagService
  refreshTransactions: () => void
  loadAssets: (args: any) => unknown
  addOutgoingRequest: (args: AddOutgoingArgs) => Promise<PaymentRequest>
  onSendComplete: () => void
  onRequestComplete: () => void
  /**
   * Current user's Aztec tag, used as `senderTag` in the XMTP transfer
   * broadcast. Pass `""` if not yet resolved — the broadcast still fires
   * and the recipient bubble carries an empty senderTag.
   */
  senderTag: string
}

/**
 * Owns the contact send/request flow: amount/confirm/sending/success/failed
 * state machine, the verbatim send pipeline (`TransactionService` →
 * `sendToken` → `recordTransaction` → `txPromise` →
 * `provingProgress.emitStageComplete("mining")` → `announceTransfer` →
 * `completeTransaction`), the proving-progress subscription, and the
 * `addOutgoing` request pipeline.
 *
 * Overlay visibility (whether the amount-flow native view is visible or
 * hidden) stays page-owned via `useOverlayVisibility`. The page is
 * responsible for flipping `setAmountFlowVisible(true)` immediately after
 * calling `startAmount` / `startConfirm`, and for wiring its own `onBack`
 * handler that calls `cancel()` plus the overlay flip.
 */
export function usePaymentFlow({
  obsidionAccount,
  usdcAsset,
  tokenService,
  sendToken,
  rollupAddress,
  tagService,
  refreshTransactions,
  loadAssets,
  addOutgoingRequest,
  onSendComplete,
  onRequestComplete,
  senderTag,
}: UsePaymentFlowArgs) {
  // Keep the latest senderTag in a ref so the async send pipeline never
  // reads a stale closure if the gateway resolves the tag mid-flight.
  const senderTagRef = useRef(senderTag)
  useEffect(() => {
    senderTagRef.current = senderTag
  }, [senderTag])

  // Memoize the broadcaster once over the XmtpClientManager singleton.
  // Same access pattern as XmtpInboxReceiverDriverMount and useXmtpInbox.
  const transferBroadcaster = useMemo(
    () => new TransferBroadcaster(createXmtpSenderAdapter(XmtpClientManager.getInstance())),
    [],
  )
  const [flowMode, setFlowMode] = useState<FlowMode>("send")
  const [flowStep, setFlowStep] = useState<FlowStep>("amount")
  const [enteredAmount, setEnteredAmount] = useState("")
  const [flowError, setFlowError] = useState("")
  const [provingStage, setProvingStage] = useState("")
  const [provingElapsed, setProvingElapsed] = useState(0)
  const [flowContact, setFlowContact] = useState<SelectedContact | null>(null)

  const provingStartRef = useRef<number>(0)
  const provingTimerRef = useRef<ReturnType<typeof setInterval> | null>(null)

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

  // ─── Imperative API ──────────────────────────────────────────────────────

  const startAmount = useCallback(
    ({ mode, contact }: { mode: FlowMode; contact: SelectedContact }) => {
      setFlowMode(mode)
      setFlowContact(contact)
      setFlowStep("amount")
      setEnteredAmount("")
      setFlowError("")
    },
    [],
  )

  const startConfirm = useCallback(
    ({
      mode,
      contact,
      amount,
    }: {
      mode: FlowMode
      contact: SelectedContact
      amount: string
    }) => {
      setFlowMode(mode)
      setFlowContact(contact)
      setEnteredAmount(amount)
      setFlowStep("confirm")
      setFlowError("")
    },
    [],
  )

  const cancel = useCallback(() => {
    setFlowStep("amount")
    setEnteredAmount("")
    setFlowError("")
    setFlowContact(null)
  }, [])

  // ─── Internal handlers wired into amountFlowProps ────────────────────────

  const onAmountEntered = useCallback((event: { nativeEvent: { amount: string } }) => {
    setEnteredAmount(event.nativeEvent.amount)
    setFlowStep("confirm")
  }, [])

  const onCancelConfirm = useCallback(() => {
    setFlowStep("amount")
  }, [])

  const onRetry = useCallback(() => {
    setFlowStep("confirm")
    setFlowError("")
  }, [])

  // ─── Send pipeline (verbatim port of handleConfirmSend) ──────────────────

  const handleConfirmSend = useCallback(async () => {
    if (!usdcAsset || !obsidionAccount || !tokenService || !flowContact) {
      Alert.alert("Error", "Account, token, or token service not available")
      return
    }

    setFlowStep("sending")
    setFlowError("")

    const transactionService = TransactionService.getInstance()
    let queueId: string | undefined

    try {
      queueId = await transactionService.startTrackingTx(
        "send",
        await getEstTime(240000),
        tokenService,
      )

      const token: TokenSDK = {
        address: usdcAsset.address,
        name: usdcAsset.name,
        symbol: usdcAsset.symbol,
        decimals: usdcAsset.decimals,
      }

      console.log("[Send] confirmSend starting", {
        recipientTag: flowContact.tag,
        amount: enteredAmount,
        token: token.symbol,
        senderTag: senderTagRef.current,
      })

      const resolveResult = await tagService.resolveL2(flowContact.tag, rollupAddress ?? "")
      if ("retired" in resolveResult) {
        Alert.alert(
          "Tag Changed",
          `@${flowContact.tag}.zk.money has been changed to @${resolveResult.successor}.zk.money. Please update your contact.`,
        )
        setFlowStep("failed")
        setFlowError("Recipient tag is no longer active")
        return
      }
      const recipientAddress = resolveResult.l2Address

      console.log("[Send] tag resolved", {
        recipientL2Address: recipientAddress,
        recipientXmtpAddress: resolveResult.xmtpAddress ?? null,
        hasTaggingPublicKey: Boolean(resolveResult.taggingPublicKey),
      })

      const result = await sendToken(token, recipientAddress, enteredAmount)

      if (result) {
        const txHash = await result.txHash
        console.log("[Send] sendToken txHash returned", { txHash })

        if (txHash && queueId) {
          transactionService.recordTransaction(queueId, txHash, "send", {
            token: {
              address: usdcAsset.address,
              name: usdcAsset.name,
              symbol: usdcAsset.symbol,
              decimals: usdcAsset.decimals,
              logo: usdcAsset.logo,
              amount: parseFloat(enteredAmount),
              price: usdcAsset.price,
            },
            recipient: recipientAddress,
          })
        }

        const sendResolved = (await result.txPromise) as SendTokenResolvedPayload
        console.log("[Send] tx mined", {
          txHash,
          amountAtomic: sendResolved.amount?.toString?.(),
          hasOffchainEvent: sendResolved.transferEventMessage !== undefined,
        })

        if (SENDER_DISCOVERY_URL && resolveResult.taggingPublicKey) {
          const myAddress = obsidionAccount.getAddress()!.toString()
          announceTransfer(
            myAddress,
            recipientAddress,
            resolveResult.taggingPublicKey,
            SENDER_DISCOVERY_URL,
          ).catch((err) => console.warn("[SenderDiscovery] Announcement failed:", err))
        }

        broadcastSendResult({
          broadcaster: transferBroadcaster,
          senderTag: senderTagRef.current,
          recipientXmtpAddress: resolveResult.xmtpAddress,
          sendResolved: {
            txHash,
            amount: sendResolved.amount,
            transferEventMessage: sendResolved.transferEventMessage,
          },
          token: {
            address: usdcAsset.address,
            symbol: usdcAsset.symbol,
            decimals: usdcAsset.decimals,
          },
          networkId: rollupAddress ?? "",
        })

        if (queueId) {
          transactionService.completeTransaction(queueId, QueueStatus.SUCCESS, txHash)
        }

        setFlowStep("success")
      } else {
        provingProgress.emitReset()
        if (queueId) {
          transactionService.completeTransaction(queueId, QueueStatus.FAILED, "Send returned null")
        }
        setFlowError("Transaction returned no result")
        setFlowStep("failed")
      }
    } catch (error) {
      console.error(
        "Send transaction error:",
        error instanceof Error ? error.message : error,
        error instanceof Error ? error.stack : "",
      )
      provingProgress.emitReset()
      if (queueId) {
        transactionService.completeTransaction(
          queueId,
          QueueStatus.FAILED,
          error instanceof Error ? error.message : "Unknown error",
        )
      }
      setFlowError(error instanceof Error ? error.message : "Unknown error")
      setFlowStep("failed")
    }
  }, [
    usdcAsset,
    obsidionAccount,
    tokenService,
    flowContact,
    enteredAmount,
    rollupAddress,
    sendToken,
    tagService,
  ])

  const handleConfirmRequest = useCallback(async () => {
    if (!flowContact) return
    const amount = parseFloat(enteredAmount)
    if (!Number.isFinite(amount) || amount <= 0) {
      setFlowStep("failed")
      setFlowError("Invalid amount")
      return
    }

    try {
      await addOutgoingRequest({
        contactTag: flowContact.tag,
        amount,
        asset: "USDC",
      })
      setFlowStep("success")
    } catch (err) {
      setFlowError(err instanceof Error ? err.message : "Could not save request")
      setFlowStep("failed")
    }
  }, [flowContact, enteredAmount, addOutgoingRequest])

  const onConfirmTap = useCallback(() => {
    if (flowMode === "send") {
      handleConfirmSend()
    } else {
      handleConfirmRequest()
    }
  }, [flowMode, handleConfirmSend, handleConfirmRequest])

  // ─── onDone — runs the post-success cleanup, then fires the page callback

  const onDone = useCallback(async () => {
    if (flowMode === "send") {
      // Refresh balance + transactions before firing the page callback so the
      // page returns to a fresh state.
      refreshTransactions()
      const usdc = ASSET_CONSTANTS.USDC
      const usdcAddr = await ContractService.getInstance().getContractAddress("USDC")
      if (usdcAddr) {
        loadAssets({
          bypassLoadingCheck: true,
          tokensToUpdateBalance: [
            {
              address: usdcAddr.toString(),
              symbol: usdc.symbol,
              decimals: usdc.decimals,
              name: usdc.name,
            },
          ],
        })
      }
      setFlowStep("amount")
      setEnteredAmount("")
      setFlowContact(null)
      onSendComplete()
    } else {
      setFlowStep("amount")
      setEnteredAmount("")
      setFlowContact(null)
      onRequestComplete()
    }
  }, [flowMode, refreshTransactions, loadAssets, onSendComplete, onRequestComplete])

  // ─── Derived ─────────────────────────────────────────────────────────────

  const balance = useMemo(() => {
    const bal = (usdcAsset as any)?.balance
    if (typeof bal === "number") return bal
    if (typeof bal === "string") {
      const n = parseFloat(bal)
      return Number.isFinite(n) ? n : 0
    }
    return 0
  }, [usdcAsset])

  const successCopy = useMemo(() => {
    if (flowMode === "request") {
      return {
        title: "Request sent!",
        subtitle: `${flowContact?.name ?? "Your contact"} will see this in their chat.`,
      }
    }
    return {
      title: "Funds sent!",
      subtitle: "Transaction complete, the funds should arrive in seconds",
    }
  }, [flowMode, flowContact])

  const amountFlowProps = {
    mode: flowMode,
    step: flowStep,
    balance,
    errorMessage: flowError,
    provingStage,
    provingElapsed,
    successTitle: successCopy.title,
    successSubtitle: successCopy.subtitle,
    onAmountEntered,
    onConfirmTap,
    onCancelConfirm,
    onRetry,
    onDone,
  }

  return {
    amountFlowProps,
    startAmount,
    startConfirm,
    cancel,
  }
}
