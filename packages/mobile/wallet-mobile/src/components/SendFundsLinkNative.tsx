import React, { useState, useCallback, useEffect, useMemo, useRef } from "react"
import { StyleSheet, Share } from "react-native"
import * as Clipboard from "expo-clipboard"
import {
  NativeSendFundsLinkView,
  type NativeSendFundsLinkSuccessDetail,
} from "../../modules/native-ui"
import { ProvingStage, provingProgress } from "@obsidion/proving-progress"
import { usePaylinkEmail, usePaylink, useAssetContext } from "@obsidion/front-core"
import type { PaylinkParams } from "@obsidion/sdk"
import { useSenderIdentity } from "../profile/useSenderIdentity"

// "intro" → "amount" → "confirm" → "sending" → "success".
// "share" is the legacy step (no longer entered on the happy path; the
// underlying Swift case is kept as dead code for follow-up cleanup per plan
// docs/plans/2026-04-25-003-feat-mobile-paylink-create-redesign-plan.md).
type SendLinkStep = "intro" | "amount" | "confirm" | "sending" | "success" | "share"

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
  useEffect(() => {
    linkStepRef.current = linkStep
  }, [linkStep])

  const paylinkHook = usePaylinkEmail()
  const { createEmailPaylink, refundPayment, sendPaylinkEmail, paylinkService } = paylinkHook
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
      if (linkStepRef.current !== "sending") {
        paylinkParamsRef.current = null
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
      setLinkAmount(amount)
      setLinkStep("sending")
      setErrorMessage("")

      try {
        const usdcAsset = assets?.find((a) => a.symbol === "USDC")
        if (!usdcAsset) {
          console.log("[SendFundsLink] ERROR: USDC not found in assets")
          setErrorMessage("USDC token not found")
          setLinkStep("amount")
          return
        }

        let result:
          | Awaited<ReturnType<typeof createDirectPaylink>>
          | Awaited<ReturnType<typeof createEmailPaylink>>
          | undefined

        if (!protectionEnabled) {
          // Direct paylink — no identity verification.
          result = await createDirectPaylink(amount, expirationDays, usdcAsset)
        } else if (validationType === "email") {
          result = await createEmailPaylink(amount, expirationDays, validationValue, usdcAsset)
        } else {
          console.log("[SendFundsLink] ERROR: unsupported validationType:", validationType)
          setErrorMessage(`${validationType} protection not yet supported`)
          setLinkStep("amount")
          return
        }

        if (!result?.success || !result.paymentLink) {
          const message = result?.error || "Failed to create paylink"
          console.log("[SendFundsLink] ERROR: paylink creation failed:", message)
          setErrorMessage(message)
          setLinkStep("amount")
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
        setLinkStep("success")

        // Send notification email for protected (email) paylinks.
        if (protectionEnabled && validationType === "email" && result.txHash) {
          sendPaylinkEmail(validationValue, result.paymentLink, result.txHash, "").catch(
            console.error,
          )
        }
      } catch (error) {
        console.log("[SendFundsLink] CATCH error:", error)
        setErrorMessage(error instanceof Error ? error.message : "Unknown error")
        setLinkStep("amount")
      }
    },
    [createEmailPaylink, createDirectPaylink, sendPaylinkEmail, assets, successDetailFor],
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
    if (linkStep === "sending") return // Can't go back while proving
    onBack()
  }, [linkStep, onBack])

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
