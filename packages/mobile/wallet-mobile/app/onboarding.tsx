import React, { useCallback, useState } from "react"
import { View, StyleSheet, TouchableOpacity, Text } from "react-native"
import { useRouter } from "expo-router"
import { useAccountContext, useAztecContext, TagService } from "@obsidion/front-core"
import { AUTH_TYPE } from "@obsidion/sdk"
import { NativeOnboardingView } from "../modules/native-ui"
import { signTagRegistration, computeRegisterMessage } from "../src/utils/tagAuth"
import { ENS_GATEWAY_URL, IS_SIMULATOR } from "../src/config"
import { TagAttestService } from "../src/backend/TagAttestService"
import { generate } from "random-words"
import {
  deriveStealthKeys,
  deriveRefundBaseKeys,
  extractViewingKeyNode,
} from "@obsidion/l1-bridge/stealth"
import { computeRegistrationMessageHash, signWithSecp256k1 } from "@/utils/stealthAuth"
import { resetApp } from "../src/utils/resetApp"
import assert from "assert"

const STEPS = ["splash", "page1", "page2", "page3", "login", "createAccount", "claimTag"] as const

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

  const currentStep = STEPS[stepIndex]

  const handleNext = useCallback(() => {
    if (stepIndex < STEPS.length - 1) {
      setStepIndex((i) => i + 1)
    }
  }, [stepIndex])

  const handleSkip = useCallback(() => {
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
        // App Attest: generate key and attest during account creation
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
          // Non-fatal — app works without attestation
        }

        const claimIdx = STEPS.indexOf("claimTag")
        setStepIndex(claimIdx)
      }
    } catch (err) {
      setCreationError(err instanceof Error ? err.message : "Account creation failed")
    } finally {
      setIsCreating(false)
    }
  }, [isCreating, createAccount])

  const handleMaybeLater = useCallback(async () => {
    setIsRegistering(true)
    setCreationStatus("Assigning your tag...")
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

          // Derive stealth keys + refund base key + signature for L1 deposits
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

          break
        }
      }
    } catch (err) {
      console.warn("[handleMaybeLater] auto-tag failed:", err instanceof Error ? err.message : err)
    } finally {
      setIsRegistering(false)
      setCreationStatus("")
    }
    router.replace("/(tabs)")
  }, [router, getSecretKey, obsidionAccount, rollupAddress])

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

        // Derive stealth keys + refund base key + signature for L1 deposits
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

        router.replace("/(tabs)")
      } catch (err) {
        setTagError(err instanceof Error ? err.message : "Registration failed")
      } finally {
        setIsRegistering(false)
      }
    },
    [obsidionAccount, router, getSecretKey, rollupAddress],
  )

  return (
    <View style={{ flex: 1 }}>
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
      <TouchableOpacity
        style={{ position: "absolute", top: 60, right: 20, padding: 8, zIndex: 999 }}
        onPress={resetApp}
      >
        <Text style={{ color: "rgba(255,255,255,0.4)", fontSize: 12 }}>Reset</Text>
      </TouchableOpacity>
    </View>
  )
}
