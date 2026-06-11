import React, { useCallback, useEffect, useRef, useState } from "react"
import { View, StyleSheet } from "react-native"
import { useRouter } from "expo-router"
import { TagService, useAccountContext } from "@obsidion/front-core"
import { AUTH_TYPE } from "@obsidion/sdk"
import {
  NativeOnboardingV3TutorialView,
  NativeOnboardingV3WelcomeView,
  OnboardingV3Phase,
} from "../modules/native-ui"
import { ENS_GATEWAY_URL } from "../src/config"
import { TagAttestService } from "../src/platform/TagAttestService"
import { recordPasskeyIdentityMapping } from "../src/platform/passkey/passkeyIdentityMapping"
import { PasskeyIdentityMapStore } from "../src/platform/passkey/PasskeyIdentityMapStore"
import { recordCurrentWalletIdentityTag } from "../src/profile/currentWalletIdentity"
import { generate } from "random-words"
import { useOnboardingTagRegistration } from "../src/hooks/useOnboardingTagRegistration"
import { claimRandomTag, resolveAvailableTag } from "../src/onboarding/claimRandomTag"

type Step = "welcome" | "tutorial"

interface SavedAccount {
  credentialId: string
  usertag: string
  l2Address: string
}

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
  const [usertag, setUsertag] = useState(generateRandomTag)
  const [savedAccounts, setSavedAccounts] = useState<SavedAccount[]>([])
  // Survives a failed tag claim so retrying "Let's go" skips passkey creation.
  const accountRef = useRef<Awaited<ReturnType<typeof createAccount>>>(undefined)

  // Saved logins from the iCloud-synced Keychain passkey-identity map,
  // newest first. Non-empty hides the tag pill and enables the picker.
  useEffect(() => {
    let cancelled = false
    PasskeyIdentityMapStore.get()
      .entries()
      .then((entries) => {
        if (cancelled) return
        const accounts = Object.entries(entries)
          .filter(([, entry]) => entry.usertag)
          .sort(([, a], [, b]) => b.updatedAt - a.updatedAt)
          .map(([credentialId, entry]) => ({
            credentialId,
            usertag: entry.usertag,
            l2Address: entry.l2Address,
          }))
        setSavedAccounts(accounts)
      })
      .catch((err) => {
        console.warn("[Onboarding] failed to load saved accounts:", err)
      })
    return () => {
      cancelled = true
    }
  }, [])

  const handleLetsGo = useCallback(async () => {
    if (phase !== "idle") return
    setErrorMessage("")
    // Saved logins exist: "Let's go" means "log back in" — open the account
    // picker instead of creating a fresh passkey. (accountRef is only set by
    // the creation flow below, which is unreachable while accounts are saved,
    // but guard anyway so a half-finished creation retry keeps creating.)
    if (savedAccounts.length > 0 && !accountRef.current) {
      setPhase("chooseAccount")
      return
    }
    try {
      let account = accountRef.current
      // The tag the claim below will target. On a fresh creation it's
      // re-resolved first; on a claim retry it's whatever the previous
      // attempt settled on (state already updated).
      let tagToClaim = usertag
      if (!account) {
        setPhase("creatingAccount")
        // Settle on an available tag BEFORE creating the passkey: the
        // credential is labeled "@<tag>" in the system sheet and iOS
        // passkeys can't be renamed after creation.
        const tagService = new TagService(ENS_GATEWAY_URL)
        tagToClaim = await resolveAvailableTag({
          preferredTag: usertag,
          isTaken: async (tag) => (await tagService.lookupTag(tag)).exists,
          generateTag: generateRandomTag,
        })
        if (tagToClaim !== usertag) setUsertag(tagToClaim)
        account = await createAccount(false, AUTH_TYPE.WEB_AUTHN, () => {}, `@${tagToClaim}`)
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

      // Claim the resolved tag (fresh random tags on "taken" — someone may
      // still have raced us between resolution and here, leaving the passkey
      // label stale; rare and harmless). Blocking: onboarding doesn't proceed
      // without a claimed tag. The account is passed explicitly — this closure
      // predates the context update that makes `obsidionAccount` visible to
      // the registration hook.
      const freshAccount = account
      const result = await claimRandomTag({
        preferredTag: tagToClaim,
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
  }, [phase, savedAccounts, createAccount, registerAvailableTag, usertag])

  const handleDismissAccountPicker = useCallback(() => {
    if (phase === "chooseAccount") setPhase("idle")
  }, [phase])

  const handleSelectAccount = useCallback(
    async (event: { nativeEvent: { usertag: string } }) => {
      const selected = savedAccounts.find((a) => a.usertag === event.nativeEvent.usertag)
      if (!selected || phase !== "chooseAccount") return
      setErrorMessage("")
      setPhase("loggingIn")
      try {
        // "@<tag>" as account name: no passkey is created on login, but the
        // stored name is what a future signing-key rotation labels its
        // replacement passkey with.
        const account = await createAccount(
          true,
          AUTH_TYPE.WEB_AUTHN,
          () => {},
          `@${selected.usertag}`,
          selected.credentialId,
        )
        if (!account) throw new Error("Could not log in to this account")

        // The MSK Keychain slot is single + device-local: a credential created
        // under an older, since-overwritten MSK derives a different address.
        // Block rather than landing the user in the wrong account.
        const l2Address = account.getAddress().toString()
        if (selected.l2Address && l2Address.toLowerCase() !== selected.l2Address) {
          throw new Error("Couldn't log in to this account on this device")
        }

        await recordCurrentWalletIdentityTag({ l2Address, tag: selected.usertag })
        await recordPasskeyIdentityMapping({ l2Address, usertag: selected.usertag })
        router.replace("/(tabs)")
      } catch (err) {
        const message = err instanceof Error ? err.message : "Could not log in"
        if (/cancel/i.test(message)) {
          setPhase("chooseAccount")
          return
        }
        setErrorMessage(message)
        setPhase("idle")
      }
    },
    [savedAccounts, phase, createAccount, router],
  )

  const handleComplete = useCallback(() => {
    router.replace("/(tabs)")
  }, [router])

  return (
    <View style={{ flex: 1 }}>
      {step === "welcome" && (
        <NativeOnboardingV3WelcomeView
          style={StyleSheet.absoluteFill}
          usertag={usertag}
          savedUsertags={savedAccounts.map((a) => a.usertag)}
          phase={phase}
          errorMessage={errorMessage}
          onLetsGo={handleLetsGo}
          onSelectAccount={handleSelectAccount}
          onDismissAccountPicker={handleDismissAccountPicker}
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
