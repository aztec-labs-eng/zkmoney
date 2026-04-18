import React, { useState, useCallback, useEffect, useRef } from "react"
import { StyleSheet } from "react-native"
import * as AppleAuthentication from "expo-apple-authentication"
import { authorize } from "react-native-app-auth"
import { NativeClaimPaylinkView } from "../../modules/native-ui"
import { provingProgress } from "@aztec/pxe/proving-progress"
import { usePaylinkEmail, usePaylink, useAccountContext, useAssetContext } from "@obsidion/front-core"
import { PaylinkService } from "@obsidion/sdk"
import type { PaylinkParams } from "@obsidion/sdk"
import { Fr } from "@aztec/aztec.js/fields"
import { GOOGLE_IOS_CLIENT_ID } from "@/config"

type ClaimStep = "input" | "claiming" | "success" | "error"

interface ClaimPaylinkNativeProps {
  visible: boolean
  onBack: () => void
  onDone: () => void
}

const PAYLINK_TYPE_LABELS: Record<string, string> = {
  paylinkEmail: "Email",
  paylinkTwitter: "Twitter",
  paylinkZKPName: "Name",
  paylinkDirect: "Direct",
}

export function ClaimPaylinkNative({ visible, onBack, onDone }: ClaimPaylinkNativeProps) {
  const [step, setStep] = useState<ClaimStep>("input")
  const [parsedAmount, setParsedAmount] = useState("")
  const [parsedType, setParsedType] = useState("")
  const [errorMessage, setErrorMessage] = useState("")
  const [provingStage, setProvingStage] = useState("")
  const [provingElapsed, setProvingElapsed] = useState(0)
  const provingStartRef = useRef<number>(0)
  const provingTimerRef = useRef<ReturnType<typeof setInterval> | null>(null)

  const parsedParamsRef = useRef<PaylinkParams | null>(null)
  const nonceRef = useRef<{ preimage: bigint; nonce: string } | null>(null)

  const { obsidionAccount } = useAccountContext()
  const { assets } = useAssetContext()
  const { claimPayment } = usePaylinkEmail()
  const { claimDirectPaylink } = usePaylink()

  // Reset state when hidden
  useEffect(() => {
    if (!visible) {
      setStep("input")
      setParsedAmount("")
      setParsedType("")
      setErrorMessage("")
      setProvingStage("")
      setProvingElapsed(0)
      parsedParamsRef.current = null
      nonceRef.current = null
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
      if (stage === "mining") {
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

  const computeNonce = useCallback(() => {
    if (!obsidionAccount) return null
    const preimage = Fr.random().toBigInt()
    const nonce = PaylinkService.computeNonce(preimage, obsidionAccount.getAddress().toBigInt())
    const result = { preimage, nonce }
    nonceRef.current = result
    return result
  }, [obsidionAccount])

  const formatAmount = useCallback(
    (amount: bigint): string => {
      const usdcAsset = assets?.find((a) => a.symbol === "USDC")
      const decimals = usdcAsset?.decimals ?? 6
      const divisor = BigInt(10 ** decimals)
      const whole = amount / divisor
      const frac = amount % divisor
      const fracStr = frac.toString().padStart(decimals, "0").slice(0, 2)
      return `${whole}.${fracStr}`
    },
    [assets],
  )

  const handleUrlPasted = useCallback(
    async (event: { nativeEvent: { url: string } }) => {
      const url = event.nativeEvent.url
      setErrorMessage("")
      setParsedAmount("")
      setParsedType("")

      try {
        const params = await PaylinkService.parsePaylinkUrl(url)
        parsedParamsRef.current = params
        setParsedAmount(formatAmount(params.amount))
        setParsedType(PAYLINK_TYPE_LABELS[params.paylinkType] ?? params.paylinkType)
      } catch (error) {
        console.error("[ClaimPaylink] Failed to parse URL:", error)
        setErrorMessage(error instanceof Error ? error.message : "Invalid payment link")
        parsedParamsRef.current = null
      }
    },
    [formatAmount],
  )

  const executeClaim = useCallback(
    async (jwt: string, provider: "google" | "apple", authorizationCode?: string) => {
      if (!parsedParamsRef.current || !nonceRef.current) {
        setErrorMessage("Missing claim data")
        setStep("error")
        return
      }

      try {
        const result = await claimPayment(
          parsedParamsRef.current,
          jwt,
          provider,
          nonceRef.current.preimage,
          authorizationCode,
        )

        if (result.success) {
          setStep("success")
        } else {
          setErrorMessage(result.error ?? "Claim failed")
          setStep("error")
        }
      } catch (error) {
        console.error("[ClaimPaylink] Claim failed:", error)
        setErrorMessage(error instanceof Error ? error.message : "Unknown error")
        setStep("error")
      }
    },
    [claimPayment],
  )

  // Direct claim — no authentication needed
  const handleClaimDirect = useCallback(async () => {
    if (!parsedParamsRef.current) return

    setStep("claiming")

    try {
      const result = await claimDirectPaylink(parsedParamsRef.current)

      if (result.success) {
        setStep("success")
      } else {
        setErrorMessage(result.error ?? "Claim failed")
        setStep("error")
      }
    } catch (error) {
      console.error("[ClaimPaylink] Direct claim failed:", error)
      setErrorMessage(error instanceof Error ? error.message : "Unknown error")
      setStep("error")
    }
  }, [claimDirectPaylink])

  // Apple Sign-In + Claim
  const handleClaimWithApple = useCallback(async () => {
    if (!parsedParamsRef.current) return

    const nonceData = computeNonce()
    if (!nonceData) {
      setErrorMessage("Account not ready")
      return
    }

    setStep("claiming")

    try {
      const credential = await AppleAuthentication.signInAsync({
        requestedScopes: [AppleAuthentication.AppleAuthenticationScope.EMAIL],
        nonce: nonceData.nonce,
      })

      if (!credential.identityToken) {
        throw new Error("No identity token received from Apple")
      }

      // Debug: decode and log the JWT payload
      try {
        const parts = credential.identityToken.split(".")
        const payload = JSON.parse(atob(parts[1]))
        console.log("[ClaimPaylink] Apple JWT payload:", JSON.stringify(payload, null, 2))
        console.log("[ClaimPaylink] Apple JWT iss:", payload.iss)
        console.log("[ClaimPaylink] Apple JWT aud:", payload.aud)
        console.log("[ClaimPaylink] Apple JWT email:", payload.email)
        console.log("[ClaimPaylink] Apple JWT nonce:", payload.nonce)
        console.log("[ClaimPaylink] Apple JWT nonce_supported:", payload.nonce_supported)
        console.log("[ClaimPaylink] Expected nonce:", nonceData.nonce)
        console.log("[ClaimPaylink] Nonce match:", payload.nonce === nonceData.nonce)
        console.log("[ClaimPaylink] authorizationCode:", credential.authorizationCode?.substring(0, 20) + "...")
      } catch (e) {
        console.log("[ClaimPaylink] Failed to decode JWT for debug:", e)
      }

      await executeClaim(credential.identityToken, "apple", credential.authorizationCode ?? undefined)
    } catch (error: unknown) {
      if ((error as { code?: string }).code === "ERR_REQUEST_CANCELED") {
        setStep("input")
        return
      }
      console.error("[ClaimPaylink] Apple Sign-In failed:", error)
      setErrorMessage(error instanceof Error ? error.message : "Apple Sign-In failed")
      setStep("error")
    }
  }, [computeNonce, executeClaim])

  // Google Sign-In + Claim (via react-native-app-auth)
  const handleClaimWithGoogle = useCallback(async () => {
    if (!parsedParamsRef.current) return

    const nonceData = computeNonce()
    if (!nonceData) {
      setErrorMessage("Account not ready")
      return
    }

    if (!GOOGLE_IOS_CLIENT_ID) {
      setErrorMessage("Google Client ID not configured")
      setStep("error")
      return
    }

    // Dev-time sanity check: the OAuth redirect URL scheme must be registered
    // in Info.plist as a CFBundleURLScheme, otherwise the callback won't route
    // back to the app and the flow hangs silently. This warns in dev; the
    // real defense is the plist entry itself (see Info.plist).
    if (__DEV__) {
      const expectedScheme = `com.googleusercontent.apps.${GOOGLE_IOS_CLIENT_ID.split(".")[0]}`
      console.log(
        `[ClaimPaylink] Google OAuth expects Info.plist CFBundleURLScheme "${expectedScheme}"`,
      )
    }

    setStep("claiming")

    try {
      const result = await authorize({
        issuer: "https://accounts.google.com",
        clientId: GOOGLE_IOS_CLIENT_ID,
        redirectUrl: `com.googleusercontent.apps.${GOOGLE_IOS_CLIENT_ID.split(".")[0]}:/oauthredirect`,
        scopes: ["openid", "email"],
        useNonce: false,
        additionalParameters: {
          nonce: nonceData.nonce,
        },
      })

      if (!result.idToken) {
        throw new Error("No id_token received from Google")
      }

      await executeClaim(result.idToken, "google")
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error)
      if (message.includes("cancelled") || message.includes("canceled")) {
        setStep("input")
        return
      }
      console.error("[ClaimPaylink] Google Sign-In failed:", error)
      setErrorMessage(message)
      setStep("error")
    }
  }, [computeNonce, executeClaim])

  const handleRetry = useCallback(() => {
    setStep("input")
    setErrorMessage("")
    setProvingStage("")
    setProvingElapsed(0)
  }, [])

  const handleBack = useCallback(() => {
    if (step === "claiming") return
    onBack()
  }, [step, onBack])

  return (
    <NativeClaimPaylinkView
      style={StyleSheet.absoluteFill}
      pointerEvents={visible ? "auto" : "none"}
      visible={visible}
      step={step}
      parsedAmount={parsedAmount}
      parsedType={parsedType}
      provingStage={provingStage}
      provingElapsed={provingElapsed}
      errorMessage={errorMessage}
      onBack={handleBack}
      onUrlPasted={handleUrlPasted}
      onClaimDirect={handleClaimDirect}
      onClaimWithApple={handleClaimWithApple}
      onClaimWithGoogle={handleClaimWithGoogle}
      onDone={onDone}
      onRetry={handleRetry}
    />
  )
}
