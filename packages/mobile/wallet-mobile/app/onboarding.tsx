import React, { useCallback, useState } from "react"
import { View, StyleSheet, TouchableOpacity, Text } from "react-native"
import { useRouter } from "expo-router"
import { useAccountContext } from "@obsidion/front-core"
import { AUTH_TYPE } from "@obsidion/sdk"
import {
  NativeOnboardingView,
  NativeOnboardingV2VerifyView,
  NativeOnboardingV2WelcomeView,
} from "../modules/native-ui"
import { ENS_GATEWAY_URL } from "../src/config"
import { TagAttestService } from "../src/platform/TagAttestService"
import { generate } from "random-words"
import { resetApp } from "../src/utils/resetApp"
import { useOnboardingTagRegistration } from "../src/hooks/useOnboardingTagRegistration"

const STEPS = ["splash", "verify", "claimTag", "welcome"] as const
type Step = (typeof STEPS)[number]

export default function OnboardingScreen() {
  const router = useRouter()
  const { createAccount } = useAccountContext()
  const registerAvailableTag = useOnboardingTagRegistration()
  const [stepIndex, setStepIndex] = useState(0)
  const [isCreating, setIsCreating] = useState(false)
  const [creationStatus, setCreationStatus] = useState("")
  const [creationError, setCreationError] = useState("")
  const [tagInput, setTagInput] = useState("")
  const [tagError, setTagError] = useState("")
  const [isRegistering, setIsRegistering] = useState(false)
  const [claimedTag, setClaimedTag] = useState("")

  const currentStep: Step = STEPS[stepIndex]

  const goTo = useCallback((step: Step) => {
    setStepIndex(STEPS.indexOf(step))
  }, [])

  const handleNext = useCallback(() => {
    setStepIndex((i) => Math.min(i + 1, STEPS.length - 1))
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
        try {
          const taggingPubKey = account
            .getCompleteAddress()
            .publicKeys.masterTaggingPublicKey.toString()
          const tagAttestService = new TagAttestService()
          await tagAttestService.attestForAccount(
            account.getAddress().toString(),
            taggingPubKey,
            ENS_GATEWAY_URL,
          )
        } catch (err) {
          console.warn("[TagAttest] attestation failed:", err)
        }
        goTo("claimTag")
      }
    } catch (err) {
      setCreationError(err instanceof Error ? err.message : "Account creation failed")
    } finally {
      setIsCreating(false)
    }
  }, [isCreating, createAccount, goTo])

  const handleMaybeLater = useCallback(async () => {
    setIsRegistering(true)
    setCreationStatus("Assigning your tag...")
    let assignedTag = ""
    let failureReason = ""
    try {
      const maxRetries = 5
      for (let i = 0; i < maxRetries; i++) {
        const words = generate({ exactly: 2, minLength: 3, maxLength: 6 }) as string[]
        const randomTag = words.join("-")
        const result = await registerAvailableTag(randomTag)
        if (result.status === "taken") continue
        assignedTag = result.tag
        break
      }
      if (!assignedTag) {
        throw new Error("Could not find an available tag")
      }
    } catch (err) {
      failureReason = err instanceof Error ? err.message : "Auto-tag failed"
      console.warn("[handleMaybeLater] auto-tag failed:", failureReason)
    } finally {
      setIsRegistering(false)
      setCreationStatus("")
    }
    if (assignedTag) {
      setClaimedTag(assignedTag)
      goTo("welcome")
    } else if (failureReason) {
      setTagError(failureReason)
    } else {
      router.replace("/(tabs)")
    }
  }, [router, registerAvailableTag, goTo])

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
        const result = await registerAvailableTag(tag)
        if (result.status === "taken") {
          setTagError("Tag already taken, try another")
          return
        }

        setClaimedTag(result.tag)
        goTo("welcome")
      } catch (err) {
        setTagError(err instanceof Error ? err.message : "Registration failed")
      } finally {
        setIsRegistering(false)
      }
    },
    [registerAvailableTag, goTo],
  )

  const handleEnterApp = useCallback(() => {
    router.replace("/(tabs)")
  }, [router])

  return (
    <View style={{ flex: 1 }}>
      {currentStep === "splash" && (
        <NativeOnboardingView
          style={StyleSheet.absoluteFill}
          step="splash"
          isCreating={false}
          creationStatus=""
          creationError=""
          onNext={handleNext}
        />
      )}

      {currentStep === "verify" && (
        <>
          <NativeOnboardingV2VerifyView
            style={StyleSheet.absoluteFill}
            isLoading={isCreating}
            onUsePasskey={handleCreateAccount}
            onExit={handleEnterApp}
          />
          {!isCreating && !!creationError && (
            <View style={styles.errorBanner} pointerEvents="none">
              <Text style={styles.errorText}>{creationError}</Text>
            </View>
          )}
        </>
      )}

      {currentStep === "claimTag" && (
        <NativeOnboardingView
          style={StyleSheet.absoluteFill}
          step="claimTag"
          isCreating={false}
          creationStatus=""
          creationError=""
          tagInput={tagInput}
          tagError={tagError}
          isRegistering={isRegistering}
          onClaimTag={handleClaimTag}
          onTagInputChanged={handleTagInputChanged}
          onMaybeLater={handleMaybeLater}
        />
      )}

      {currentStep === "welcome" && (
        <NativeOnboardingV2WelcomeView
          style={StyleSheet.absoluteFill}
          handle={claimedTag}
          displayName={claimedTag}
          onContinue={handleEnterApp}
          onExit={handleEnterApp}
        />
      )}

      <TouchableOpacity style={styles.resetButton} onPress={resetApp}>
        <Text style={styles.resetText}>Reset</Text>
      </TouchableOpacity>
    </View>
  )
}

const styles = StyleSheet.create({
  resetButton: { position: "absolute", top: 60, right: 20, padding: 8, zIndex: 999 },
  resetText: { color: "rgba(255,255,255,0.4)", fontSize: 12 },
  errorBanner: {
    position: "absolute",
    left: 24,
    right: 24,
    bottom: 120,
    padding: 12,
    borderRadius: 8,
    backgroundColor: "rgba(255, 64, 64, 0.15)",
  },
  errorText: { color: "#ff8080", fontSize: 14, textAlign: "center" },
})
