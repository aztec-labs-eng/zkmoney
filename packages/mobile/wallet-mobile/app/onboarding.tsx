import React, { useCallback, useState } from "react"
import { View, StyleSheet, TouchableOpacity, Text } from "react-native"
import { useRouter } from "expo-router"
import { useAccountContext, useAztecContext, TagService } from "@obsidion/front-core"
import { AUTH_TYPE } from "@obsidion/sdk"
import {
  NativeOnboardingView,
  NativeOnboardingV2VerifyView,
  NativeOnboardingV2WelcomeView,
} from "../modules/native-ui"
import { signTagRegistration, computeRegisterMessage } from "../src/utils/tagAuth"
import { ENS_GATEWAY_URL, IS_SIMULATOR } from "../src/config"
import { TagAttestService } from "../src/platform/TagAttestService"
import { generate } from "random-words"
import {
  deriveStealthKeys,
  deriveRefundBaseKeys,
  extractViewingKeyNode,
} from "@obsidion/l1-bridge/stealth"
import { computeRegistrationMessageHash, signWithSecp256k1 } from "@/utils/stealthAuth"
import { resetApp } from "../src/utils/resetApp"
import assert from "assert"

const STEPS = ["splash", "verify", "claimTag", "welcome"] as const
type Step = (typeof STEPS)[number]

export default function OnboardingScreen() {
  const router = useRouter()
  const { createAccount, obsidionAccount, getSecretKey } = useAccountContext()
  const { rollupAddress } = useAztecContext()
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
    try {
      const secretKey = await getSecretKey()
      const l2Address = obsidionAccount?.getAddress().toString() ?? ""
      if (secretKey && l2Address) {
        const tagService = new TagService(ENS_GATEWAY_URL)
        const maxRetries = 5
        for (let i = 0; i < maxRetries; i++) {
          const words = generate({ exactly: 2, minLength: 3, maxLength: 6 }) as string[]
          const randomTag = words.join("-")
          const lookup = await tagService.lookupTag(randomTag)
          if (lookup.exists) continue
          const { signature, taggingPubKey } = await signTagRegistration(
            secretKey,
            randomTag,
            l2Address,
          )

          const tagAttestService = new TagAttestService()
          const msgHash = computeRegisterMessage(randomTag, l2Address, taggingPubKey)
          const { attestAssertion, attestKeyId } = await tagAttestService
            .generateTagAssertion(Buffer.from(msgHash))
            .catch(() => ({}) as { attestAssertion?: string; attestKeyId?: string })

          const stealth = deriveStealthKeys(secretKey.toBigInt())
          const refundBase = deriveRefundBaseKeys(secretKey.toBigInt())
          const viewingKeyNode = extractViewingKeyNode(stealth.viewingPrivateKey)
          const xpriv = viewingKeyNode.privateExtendedKey
          const msgHashStealth = computeRegistrationMessageHash(
            randomTag,
            stealth.spendingPublicKey,
            l2Address,
            xpriv,
            refundBase.refundBasePublicKey,
          )
          const stealthSig = signWithSecp256k1(
            stealth.spendingPrivateKey,
            msgHashStealth,
            stealth.spendingPublicKey,
          )
          const stealthKeys = {
            spendingPublicKey: stealth.spendingPublicKey,
            viewingKeyNodeXpriv: xpriv,
            refundBasePublicKey: refundBase.refundBasePublicKey,
            stealthSignature: stealthSig,
          }
          assert(stealthKeys, "Stealth keys not derived")
          if (!IS_SIMULATOR) {
            assert(attestAssertion, "Tagging public key not derived")
          }

          await tagService.registerTag(
            randomTag,
            l2Address,
            taggingPubKey,
            rollupAddress ?? "",
            signature,
            attestAssertion,
            attestKeyId,
            stealthKeys,
          )
          assignedTag = randomTag
          break
        }
      }
    } catch (err) {
      console.warn("[handleMaybeLater] auto-tag failed:", err instanceof Error ? err.message : err)
    } finally {
      setIsRegistering(false)
      setCreationStatus("")
    }
    if (assignedTag) {
      setClaimedTag(assignedTag)
      goTo("welcome")
    } else {
      router.replace("/(tabs)")
    }
  }, [router, getSecretKey, obsidionAccount, rollupAddress, goTo])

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
        const tagService = new TagService(ENS_GATEWAY_URL)
        const lookup = await tagService.lookupTag(tag)
        if (lookup.exists) {
          setTagError("Tag already taken, try another")
          return
        }

        const secretKey = await getSecretKey()
        if (!secretKey) throw new Error("Secret key not available")

        const l2Address = obsidionAccount?.getAddress().toString() ?? ""

        const { signature, taggingPubKey } = await signTagRegistration(secretKey, tag, l2Address)

        const tagAttestService = new TagAttestService()
        const msgHash = computeRegisterMessage(tag, l2Address, taggingPubKey)
        const { attestAssertion, attestKeyId } = await tagAttestService
          .generateTagAssertion(Buffer.from(msgHash))
          .catch(() => ({}) as { attestAssertion?: string; attestKeyId?: string })

        const stealth = deriveStealthKeys(secretKey.toBigInt())
        const refundBase = deriveRefundBaseKeys(secretKey.toBigInt())
        const viewingKeyNode = extractViewingKeyNode(stealth.viewingPrivateKey)
        const xpriv = viewingKeyNode.privateExtendedKey
        const msgHashStealth = computeRegistrationMessageHash(
          tag,
          stealth.spendingPublicKey,
          l2Address,
          xpriv,
          refundBase.refundBasePublicKey,
        )
        const stealthSig = signWithSecp256k1(
          stealth.spendingPrivateKey,
          msgHashStealth,
          stealth.spendingPublicKey,
        )
        const stealthKeys = {
          spendingPublicKey: stealth.spendingPublicKey,
          viewingKeyNodeXpriv: xpriv,
          refundBasePublicKey: refundBase.refundBasePublicKey,
          stealthSignature: stealthSig,
        }
        assert(stealthKeys, "Stealth keys not derived")

        await tagService.registerTag(
          tag,
          l2Address,
          taggingPubKey,
          rollupAddress ?? "",
          signature,
          attestAssertion,
          attestKeyId,
          stealthKeys,
        )

        setClaimedTag(tag)
        goTo("welcome")
      } catch (err) {
        setTagError(err instanceof Error ? err.message : "Registration failed")
      } finally {
        setIsRegistering(false)
      }
    },
    [obsidionAccount, getSecretKey, rollupAddress, goTo],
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
