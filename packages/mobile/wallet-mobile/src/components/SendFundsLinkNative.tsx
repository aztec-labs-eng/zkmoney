import React, { useState, useCallback, useEffect, useRef } from "react"
import { StyleSheet, Share } from "react-native"
import * as Clipboard from "expo-clipboard"
import { NativeSendFundsLinkView } from "../../modules/native-ui"
import { ProvingStage, provingProgress } from "@obsidion/proving-progress"
import { usePaylinkEmail, usePaylink, useAssetContext } from "@obsidion/front-core"
import type { PaylinkParams } from "@obsidion/sdk"

type SendLinkStep = "amount" | "sending" | "share"

interface SendFundsLinkNativeProps {
  visible: boolean
  onBack: () => void
  onDone: () => void
}

export function SendFundsLinkNative({ visible, onBack, onDone }: SendFundsLinkNativeProps) {
  const [linkStep, setLinkStep] = useState<SendLinkStep>("amount")
  const [linkAmount, setLinkAmount] = useState("")
  const [provingStage, setProvingStage] = useState("")
  const [provingElapsed, setProvingElapsed] = useState(0)
  const [paylinkUrl, setPaylinkUrl] = useState("")
  const [createdTimestamp, setCreatedTimestamp] = useState("")
  const [errorMessage, setErrorMessage] = useState("")
  const provingStartRef = useRef<number>(0)
  const provingTimerRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const paylinkParamsRef = useRef<PaylinkParams | null>(null)

  const paylinkHook = usePaylinkEmail()
  const { createEmailPaylink, refundPayment, sendPaylinkEmail, paylinkService } = paylinkHook
  const directHook = usePaylink()
  const { createDirectPaylink, refundPaylink: refundDirectPaylink } = directHook
  const { assets } = useAssetContext()

  // Re-render on service/asset changes
  useEffect(() => {}, [paylinkService, assets])

  // Reset state when hidden
  useEffect(() => {
    if (!visible) {
      setLinkStep("amount")
      setLinkAmount("")
      setProvingStage("")
      setProvingElapsed(0)
      setPaylinkUrl("")
      setCreatedTimestamp("")
      setErrorMessage("")
      paylinkParamsRef.current = null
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

        if (!protectionEnabled) {
          // Direct paylink — no identity verification
          const result = await createDirectPaylink(amount, expirationDays, usdcAsset)

          if (result.success && result.paymentLink) {
            setPaylinkUrl(result.paymentLink)
            setCreatedTimestamp(formatTimestamp(new Date()))
            paylinkParamsRef.current = result.paylinkParams ?? null
            setLinkStep("share")
          } else {
            console.log("[SendFundsLink] ERROR: createDirectPaylink failed:", result.error)
            setErrorMessage(result.error || "Failed to create paylink")
            setLinkStep("amount")
          }
        } else if (validationType === "email") {
          const result = await createEmailPaylink(amount, expirationDays, validationValue, usdcAsset)

          if (result.success && result.paymentLink) {
            setPaylinkUrl(result.paymentLink)
            setCreatedTimestamp(formatTimestamp(new Date()))
            paylinkParamsRef.current = result.paylinkParams ?? null
            setLinkStep("share")

            // Send notification email
            if (result.txHash) {
              sendPaylinkEmail(validationValue, result.paymentLink, result.txHash, "").catch(
                console.error,
              )
            }
          } else {
            console.log("[SendFundsLink] ERROR: createEmailPaylink failed:", result.error)
            setErrorMessage(result.error || "Failed to create paylink")
            setLinkStep("amount")
          }
        } else {
          console.log("[SendFundsLink] ERROR: unsupported validationType:", validationType)
          setErrorMessage(`${validationType} protection not yet supported`)
          setLinkStep("amount")
        }
      } catch (error) {
        console.log("[SendFundsLink] CATCH error:", error)
        setErrorMessage(error instanceof Error ? error.message : "Unknown error")
        setLinkStep("amount")
      }
    },
    [createEmailPaylink, createDirectPaylink, sendPaylinkEmail, assets],
  )

  const handleCopyLink = useCallback(async () => {
    if (paylinkUrl) {
      await Clipboard.setStringAsync(paylinkUrl)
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
      style={StyleSheet.absoluteFill}
      pointerEvents={visible ? "auto" : "none"}
      visible={visible}
      step={linkStep}
      amount={linkAmount}
      provingStage={provingStage}
      provingElapsed={provingElapsed}
      paylinkUrl={paylinkUrl}
      createdTimestamp={createdTimestamp}
      errorMessage={errorMessage}
      onBack={handleBack}
      onSendTap={handleSendTap}
      onCopyLink={handleCopyLink}
      onShareLink={handleShareLink}
      onCancelPaylink={handleCancelPaylink}
      onDone={onDone}
    />
  )
}
