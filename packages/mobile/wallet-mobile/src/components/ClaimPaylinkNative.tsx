import React, { useState, useCallback, useEffect, useRef, useMemo } from "react"
import { StyleSheet } from "react-native"
import * as AppleAuthentication from "expo-apple-authentication"
import { authorize } from "react-native-app-auth"
import { NativeClaimPaylinkView } from "../../modules/native-ui"
import { ProvingStage, provingProgress } from "@obsidion/proving-progress"
import {
  usePaylinkEmail,
  usePaylink,
  useAccountContext,
  useAssetContext,
  usePaylinkRegistryContext,
} from "@obsidion/front-core"
import { PaylinkService } from "@obsidion/sdk"
import type { PaylinkParams } from "@obsidion/sdk"
import { Fr } from "@aztec/aztec.js/fields"
import { GOOGLE_IOS_CLIENT_ID } from "@/config"
import { createZkJwtService, ZkJwtProgress, type CachedZkProof } from "@/platform"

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
  const [cachedEmail, setCachedEmail] = useState("")
  const provingStartRef = useRef<number>(0)
  const provingTimerRef = useRef<ReturnType<typeof setInterval> | null>(null)

  const parsedParamsRef = useRef<PaylinkParams | null>(null)
  const nonceRef = useRef<{ preimage: bigint; nonce: string } | null>(null)
  const cachedZkProofRef = useRef<CachedZkProof | null>(null)

  const { obsidionAccount } = useAccountContext()
  const { assets } = useAssetContext()
  const { claimPayment, claimZkPayment } = usePaylinkEmail()
  const { claimDirectPaylink } = usePaylink()
  const { emailRegistryService } = usePaylinkRegistryContext()

  const zkJwtService = useMemo(() => {
    if (!emailRegistryService || !obsidionAccount) {
      return createZkJwtService()
    }
    const account = obsidionAccount
    return createZkJwtService({
      registry: {
        isValidJwk: (jwkId) => emailRegistryService.isValidJwk(jwkId, account),
        isAudAllowed: (audHash) => emailRegistryService.isAudAllowed(audHash, account),
      },
    })
  }, [emailRegistryService, obsidionAccount])

  const resetAll = useCallback(() => {
    setStep("input")
    setParsedAmount("")
    setParsedType("")
    setErrorMessage("")
    setProvingStage("")
    setProvingElapsed(0)
    setCachedEmail("")
    parsedParamsRef.current = null
    nonceRef.current = null
    cachedZkProofRef.current = null
  }, [])

  // Reset state when hidden
  useEffect(() => {
    if (!visible) resetAll()
  }, [visible, resetAll])

  // Check for interrupted zkJWT proving on mount
  useEffect(() => {
    zkJwtService.checkAndRecoverProving()
  }, [zkJwtService])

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
      setCachedEmail("")
      cachedZkProofRef.current = null

      try {
        const params = await PaylinkService.parsePaylinkUrl(url)
        parsedParamsRef.current = params
        setParsedAmount(formatAmount(params.amount))
        setParsedType(PAYLINK_TYPE_LABELS[params.paylinkType] ?? params.paylinkType)

        if (obsidionAccount) {
          const callerAddress = obsidionAccount.getAddress().toString()
          const cached = await zkJwtService.matchProofForPaylink(
            callerAddress,
            params.paylinkType,
            params.commitment?.toString(),
          )
          if (cached) {
            cachedZkProofRef.current = cached
            setCachedEmail(cached.email || "")
            console.log(
              "[ClaimPaylink] Found valid cached zkJWT proof for target email:",
              cached.email,
            )
          }
        }
      } catch (error) {
        console.error("[ClaimPaylink] Failed to parse URL:", error)
        setErrorMessage(error instanceof Error ? error.message : "Invalid payment link")
        parsedParamsRef.current = null
      }
    },
    [formatAmount, obsidionAccount, zkJwtService],
  )

  // Claim via the existing JWT-in-circuit path (paylinkEmail)
  const executeClaim = useCallback(
    async (jwt: string, provider: "google" | "apple", authorizationCode?: string) => {
      const params = parsedParamsRef.current
      const nonce = nonceRef.current
      if (!params || !nonce) {
        setErrorMessage("Missing claim data")
        setStep("error")
        return
      }

      // Proving starts: release refs so stale data can't leak into a later session
      parsedParamsRef.current = null
      nonceRef.current = null
      cachedZkProofRef.current = null

      try {
        const result = await claimPayment(params, jwt, provider, nonce.preimage, authorizationCode)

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

  // Claim via the ZK proof path (paylinkEmail)
  const executeZkClaim = useCallback(
    async (jwt: string, provider: "google" | "apple") => {
      const params = parsedParamsRef.current
      const nonce = nonceRef.current
      let zkProof = cachedZkProofRef.current
      if (!params || !obsidionAccount) {
        setErrorMessage("Missing claim data")
        setStep("error")
        return
      }

      // Proving starts: release refs so stale data can't leak into a later session
      parsedParamsRef.current = null
      nonceRef.current = null
      cachedZkProofRef.current = null

      try {
        const callerAddress = obsidionAccount.getAddress().toString()
        console.log(
          "[ClaimPaylink] executeZkClaim — provider:",
          provider,
          "jwt length:",
          jwt.length,
        )

        if (!zkProof) {
          if (!nonce) {
            throw new Error("Nonce not computed — OAuth required for fresh proof")
          }
          console.log("[ClaimPaylink] No cached proof, generating fresh zkJWT proof...")
          // Generate proof on-device and cache it
          await new Promise<void>((resolve, reject) => {
            zkJwtService.proveInBackground(jwt, provider, nonce.preimage, callerAddress, {
              onProgress: (p: ZkJwtProgress) => {
                console.log(`[ClaimPaylink] zkJWT ${p.stage}`)
              },
              onComplete: () => {
                console.log("[ClaimPaylink] zkJWT proof generation complete")
                resolve()
              },
              onError: (err: Error) => {
                console.error("[ClaimPaylink] zkJWT proof generation failed:", err.message)
                reject(err)
              },
            })
          })

          console.log("[ClaimPaylink] Loading cached proof after generation...")
          const commitmentHex = params.commitment?.toString()
          if (!commitmentHex) {
            throw new Error("paylinkEmail link is missing commitmentHash")
          }
          zkProof = await zkJwtService.getCachedZkProof(callerAddress, commitmentHex)
          if (!zkProof) {
            throw new Error("Failed to generate zkJWT proof")
          }
          console.log("[ClaimPaylink] Proof cached, proceeding to claim")
        } else {
          console.log("[ClaimPaylink] Using cached proof")
        }

        console.log("[ClaimPaylink] Calling claimZkPayment...")
        const result = await claimZkPayment(params, zkProof)

        if (result.success) {
          setStep("success")
        } else {
          setErrorMessage(result.error ?? "Claim failed")
          setStep("error")
        }
      } catch (error) {
        console.error("[ClaimPaylink] ZK claim failed:", error)
        setErrorMessage(error instanceof Error ? error.message : "Unknown error")
        setStep("error")
      }
    },
    [claimZkPayment, obsidionAccount, zkJwtService],
  )

  // Direct claim — no authentication needed
  const handleClaimDirect = useCallback(async () => {
    const params = parsedParamsRef.current
    if (!params) return

    setStep("claiming")

    // Proving starts: release refs so stale data can't leak into a later session
    parsedParamsRef.current = null
    nonceRef.current = null
    cachedZkProofRef.current = null

    try {
      const result = await claimDirectPaylink(params)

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

  // Cached proof claim — no OAuth needed
  const handleClaimCached = useCallback(async () => {
    if (!parsedParamsRef.current || !cachedZkProofRef.current) return

    setStep("claiming")
    await executeZkClaim("", cachedZkProofRef.current.provider)
  }, [executeZkClaim])

  // Apple Sign-In + Claim (routes to ZK or legacy path based on paylink type)
  const handleClaimWithApple = useCallback(async () => {
    if (!parsedParamsRef.current) return
    const isZk = parsedParamsRef.current.paylinkType === "paylinkEmail"

    // For ZK path with cached proof, skip OAuth entirely
    if (isZk && cachedZkProofRef.current) {
      setStep("claiming")
      await executeZkClaim("", "apple")
      return
    }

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

      if (isZk) {
        await executeZkClaim(credential.identityToken, "apple")
      } else {
        await executeClaim(
          credential.identityToken,
          "apple",
          credential.authorizationCode ?? undefined,
        )
      }
    } catch (error: unknown) {
      if ((error as { code?: string }).code === "ERR_REQUEST_CANCELED") {
        setStep("input")
        return
      }
      console.error("[ClaimPaylink] Apple Sign-In failed:", error)
      setErrorMessage(error instanceof Error ? error.message : "Apple Sign-In failed")
      setStep("error")
    }
  }, [computeNonce, executeClaim, executeZkClaim])

  // Google Sign-In + Claim (routes to ZK or legacy path based on paylink type)
  const handleClaimWithGoogle = useCallback(async () => {
    if (!parsedParamsRef.current) return
    const isZk = parsedParamsRef.current.paylinkType === "paylinkEmail"

    // For ZK path with cached proof, skip OAuth entirely
    if (isZk && cachedZkProofRef.current) {
      setStep("claiming")
      await executeZkClaim("", "google")
      return
    }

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
        redirectUrl: `com.googleusercontent.apps.${
          GOOGLE_IOS_CLIENT_ID.split(".")[0]
        }:/oauthredirect`,
        scopes: ["openid", "email"],
        useNonce: false,
        additionalParameters: {
          nonce: nonceData.nonce,
        },
      })

      if (!result.idToken) {
        throw new Error("No id_token received from Google")
      }

      if (isZk) {
        await executeZkClaim(result.idToken, "google")
      } else {
        await executeClaim(result.idToken, "google")
      }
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
  }, [computeNonce, executeClaim, executeZkClaim])

  const handleRetry = useCallback(() => {
    resetAll()
  }, [resetAll])

  const handleBack = useCallback(() => {
    if (step === "claiming") return
    resetAll()
    onBack()
  }, [step, onBack, resetAll])

  const handleDone = useCallback(() => {
    resetAll()
    onDone()
  }, [onDone, resetAll])

  return (
    <NativeClaimPaylinkView
      style={[StyleSheet.absoluteFill, { zIndex: 1 }]}
      pointerEvents={visible ? "auto" : "none"}
      visible={visible}
      step={step}
      parsedAmount={parsedAmount}
      parsedType={parsedType}
      provingStage={provingStage}
      provingElapsed={provingElapsed}
      errorMessage={errorMessage}
      hasCachedProof={!!cachedZkProofRef.current}
      cachedEmail={cachedEmail}
      onBack={handleBack}
      onUrlPasted={handleUrlPasted}
      onClaimDirect={handleClaimDirect}
      onClaimCached={handleClaimCached}
      onClaimWithApple={handleClaimWithApple}
      onClaimWithGoogle={handleClaimWithGoogle}
      onDone={handleDone}
      onRetry={handleRetry}
    />
  )
}
