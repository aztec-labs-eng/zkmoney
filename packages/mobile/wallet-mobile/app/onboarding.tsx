import React, { useCallback, useRef, useState } from "react"
import { View, StyleSheet } from "react-native"
import { useRouter } from "expo-router"
import { useAccountContext } from "@obsidion/front-core"
import { AUTH_TYPE } from "@obsidion/sdk"
import {
  NativeOnboardingV3TutorialView,
  NativeOnboardingV3WelcomeView,
  OnboardingV3Phase,
} from "../modules/native-ui"
import { ENS_GATEWAY_URL } from "../src/config"
import { TagAttestService } from "../src/platform/TagAttestService"
import { recordPasskeyIdentityMapping } from "../src/platform/passkey/passkeyIdentityMapping"
import { generate } from "random-words"
import { useOnboardingTagRegistration } from "../src/hooks/useOnboardingTagRegistration"
import { claimRandomTag } from "../src/onboarding/claimRandomTag"

type Step = "welcome" | "tutorial"

function generateRandomTag(): string {
  const words = generate({ exactly: 2, minLength: 3, maxLength: 6 }) as string[]
  return words.join("-")
}

export default function OnboardingScreen() {
  const router = useRouter()
  const { createAccount } = useAccountContext()
  const registerAvailableTag = useOnboardingTagRegistration()
  const [step, setStep] = useState<Step>("welcome")
  const [phase, setPhase] = useState<OnboardingV3Phase>("idle")
  const [errorMessage, setErrorMessage] = useState("")
  const [usertag] = useState(generateRandomTag)
  // Survives a failed tag claim so retrying "Let's go" skips passkey creation.
  const accountRef = useRef<Awaited<ReturnType<typeof createAccount>>>(undefined)

  const handleLetsGo = useCallback(async () => {
    if (phase !== "idle") return
    setErrorMessage("")
    try {
      let account = accountRef.current
      if (!account) {
        setPhase("creatingAccount")
        account = await createAccount(false, AUTH_TYPE.WEB_AUTHN, () => {}, "Mobile Account")
        if (!account) {
          setPhase("idle")
          return
        }
        accountRef.current = account

        setPhase("preparingWallet")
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
        await recordPasskeyIdentityMapping({ l2Address: account.getAddress().toString() })
      } else {
        setPhase("preparingWallet")
      }

      // Claim the tag shown on the welcome screen (fresh random tags on "taken").
      // Blocking: onboarding doesn't proceed without a claimed tag. The account
      // is passed explicitly — this closure predates the context update that
      // makes `obsidionAccount` visible to the registration hook.
      const freshAccount = account
      const result = await claimRandomTag({
        preferredTag: usertag,
        register: (tag) => registerAvailableTag(tag, freshAccount),
        generateTag: generateRandomTag,
      })
      if (result.status === "exhausted") {
        throw new Error("Could not find an available tag")
      }

      setStep("tutorial")
    } catch (err) {
      const fallback = accountRef.current ? "Could not claim your tag" : "Account creation failed"
      setErrorMessage(err instanceof Error ? err.message : fallback)
      setPhase("idle")
    }
  }, [phase, createAccount, registerAvailableTag, usertag])

  const handleLogin = useCallback(() => {
    // No login flow exists yet — see docs/superpowers/plans/2026-06-10-onboarding-v3-flow.md.
    console.warn("[Onboarding] log in tapped — flow not implemented")
  }, [])

  const handleComplete = useCallback(() => {
    router.replace("/(tabs)")
  }, [router])

  return (
    <View style={{ flex: 1 }}>
      {step === "welcome" && (
        <NativeOnboardingV3WelcomeView
          style={StyleSheet.absoluteFill}
          usertag={usertag}
          phase={phase}
          errorMessage={errorMessage}
          onLetsGo={handleLetsGo}
          onLogin={handleLogin}
        />
      )}

      {step === "tutorial" && (
        <NativeOnboardingV3TutorialView
          style={StyleSheet.absoluteFill}
          onComplete={handleComplete}
        />
      )}
    </View>
  )
}
