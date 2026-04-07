import React, { useCallback, useState } from "react"
import { StyleSheet } from "react-native"
import { useRouter } from "expo-router"
import { useAccountContext, useAztecContext, TagService } from "@obsidion/front-core"
import { AUTH_TYPE } from "@obsidion/sdk"
import { SecureKeys } from "@obsidion/react-native-keys"
import { Fr } from "@aztec/foundation/curves/bn254"
import { NativeOnboardingView } from "../modules/native-ui"
import { useEnrollment } from "../src/contexts/EnrollmentContext"
import { getAppAttestCircuitManifest, getAppAttestVkBase64 } from "@/backend/appAttest/appAttestCircuit"
import { signTagRegistration } from "../src/utils/tagAuth"
import { ENS_GATEWAY_URL } from "../src/config"

const STEPS = ["splash", "page1", "page2", "page3", "login", "createAccount", "claimTag"] as const

export default function OnboardingScreen() {
  const router = useRouter()
  const { createAccount, setObsidionAccount, obsidionAccount } = useAccountContext()
  const { rollupAddress } = useAztecContext()
  const { enroll: enrollSponsorZk } = useEnrollment()
  const [stepIndex, setStepIndex] = useState(0)
  const [isCreating, setIsCreating] = useState(false)
  const [creationStatus, setCreationStatus] = useState("")
  const [creationError, setCreationError] = useState("")
  const [tagInput, setTagInput] = useState("")
  const [tagError, setTagError] = useState("")
  const [isRegistering, setIsRegistering] = useState(false)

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

  const handleTagInputChanged = useCallback((event: { nativeEvent: { text: string } }) => {
    setTagInput(event.nativeEvent.text)
    setTagError("")
  }, [])

  const handleClaimTag = useCallback(
    async (event: { nativeEvent: { tag: string } }) => {
      const tag = event.nativeEvent.tag
      setIsRegistering(true)
      setTagError("")
      try {
        const hex = await SecureKeys.loadMasterSecret()
        const secretKey = Fr.fromString(hex)

        const l2Address = obsidionAccount?.getAddress().toString() ?? ""

        const { signature, grumpkinPublicKey } = await signTagRegistration(
          secretKey,
          tag,
          l2Address,
        )

        const tagService = new TagService(ENS_GATEWAY_URL)
        await tagService.registerTag(tag, l2Address, grumpkinPublicKey, rollupAddress ?? "", signature)

        // Success — dismiss onboarding
        handleMaybeLater()
      } catch (err) {
        setTagError(err instanceof Error ? err.message : "Registration failed")
      } finally {
        setIsRegistering(false)
      }
    },
    [obsidionAccount, handleMaybeLater],
  )

  return (
    <NativeOnboardingView
      style={StyleSheet.absoluteFill}
      step={currentStep}
      isCreating={isCreating}
      creationStatus={creationStatus}
      creationError={creationError}
      tagInput={tagInput}
      tagError={tagError}
      isRegistering={isRegistering}
      onNext={handleNext}
      onSkip={handleSkip}
      onCreateAccount={handleCreateAccount}
      onClaimTag={handleClaimTag}
      onTagInputChanged={handleTagInputChanged}
      onMaybeLater={handleMaybeLater}
    />
  )
}
