import React, { useCallback, useState } from "react"
import { StyleSheet } from "react-native"
import { useRouter } from "expo-router"
import { useAccountContext } from "@obsidion/front-core"
import { AUTH_TYPE } from "@obsidion/sdk"
import { NativeOnboardingView } from "../modules/native-ui"
import { useEnrollment } from "../src/contexts/EnrollmentContext"
import { getAppAttestCircuitManifest, getAppAttestVkBase64 } from "@/backend/appAttestCircuit"

const STEPS = ["splash", "page1", "page2", "page3", "login", "createAccount", "claimTag"] as const

export default function OnboardingScreen() {
  const router = useRouter()
  const { createAccount, setObsidionAccount } = useAccountContext()
  const { enroll: enrollSponsorZk } = useEnrollment()
  const [stepIndex, setStepIndex] = useState(0)
  const [isCreating, setIsCreating] = useState(false)
  const [creationStatus, setCreationStatus] = useState("")
  const [creationError, setCreationError] = useState("")

  const currentStep = STEPS[stepIndex]

  const handleNext = useCallback(() => {
    if (stepIndex < STEPS.length - 1) {
      setStepIndex((i) => i + 1)
    }
  }, [stepIndex])

  const handleSkip = useCallback(() => {
    // Jump to createAccount step
    const createIdx = STEPS.indexOf("createAccount")
    setStepIndex(createIdx)
  }, [])

  const handleCreateAccount = useCallback(async () => {
    if (isCreating) return
    setIsCreating(true)
    setCreationError("")
    setCreationStatus("Creating account...")
    try {
      const account = await createAccount(
        false,
        AUTH_TYPE.WEB_AUTHN,
        setCreationStatus,
        "Mobile Account",
      )
      if (account) {
        setObsidionAccount(account)

        // Fire-and-forget: start App Attest enrollment + cert chain proof in background.
        // The proof generates on a native background thread. User can use the wallet
        // immediately — transactions will use sponsor ZK once enrollment completes.
        try {
          console.log("Starting App Attest enrollment")
          const circuitManifest = getAppAttestCircuitManifest()
          const vk = getAppAttestVkBase64()
          enrollSponsorZk(circuitManifest, vk)
          console.log("App Attest enrollment started")
        } catch (err) {
          console.warn("[onboarding] error:", err)
        }

        // Advance to claim tag
        const claimIdx = STEPS.indexOf("claimTag")
        setStepIndex(claimIdx)
      }
    } catch (err) {
      setCreationError(err instanceof Error ? err.message : "Account creation failed")
    } finally {
      setIsCreating(false)
    }
  }, [isCreating, createAccount, setObsidionAccount])

  const handleMaybeLater = useCallback(() => {
    router.replace("/(tabs)")
  }, [router])

  return (
    <NativeOnboardingView
      style={StyleSheet.absoluteFill}
      step={currentStep}
      isCreating={isCreating}
      creationStatus={creationStatus}
      creationError={creationError}
      onNext={handleNext}
      onSkip={handleSkip}
      onCreateAccount={handleCreateAccount}
      onClaimTag={() => {}}
      onMaybeLater={handleMaybeLater}
    />
  )
}
