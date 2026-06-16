import React, { useCallback, useEffect, useRef, useState } from "react"
import { View, StyleSheet } from "react-native"
import { useRouter } from "expo-router"
import { AccountStorage, TagService, useAccountContext } from "@obsidion/front-core"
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
import { isSecurityKeyPrfSupported } from "../src/platform/passkey/prfOsFloor"
import { recordCurrentWalletIdentityTag } from "../src/profile/currentWalletIdentity"
import { generate } from "random-words"
import { useOnboardingTagRegistration } from "../src/hooks/useOnboardingTagRegistration"
import { useShakeOverride } from "../src/hooks/useShakeToReset"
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
  // Synchronous re-entry guard for the create flow — `phase` is async React state,
  // so a fast double-tap could otherwise start two creates.
  const inFlightCreateRef = useRef(false)
  // Which dispatch the next fresh create uses; set by the create affordances
  // ("Let's go" → combined on iOS 26.4+ else platform; the YubiKey button →
  // forced security-key). The actual authenticator type is detected from the
  // resulting credential, not from this input.
  const createModeRef = useRef<"combined" | "platform" | "security-key">("platform")

  // No-backup acknowledgement gate. front-core (useAccount) calls
  // `onSecurityKeyDetected` AFTER a create resolves to a security key and BEFORE
  // the on-chain deploy; we surface the SwiftUI warning sheet and resolve the
  // promise on the user's ack/decline. A decline aborts the create (orphan only).
  const [showSecurityKeyWarning, setShowSecurityKeyWarning] = useState(false)
  const securityKeyAckResolverRef = useRef<((ok: boolean) => void) | undefined>(undefined)
  const onSecurityKeyDetected = useCallback(
    () =>
      new Promise<boolean>((resolve) => {
        securityKeyAckResolverRef.current = resolve
        setShowSecurityKeyWarning(true)
      }),
    [],
  )
  const resolveSecurityKeyWarning = useCallback((ok: boolean) => {
    setShowSecurityKeyWarning(false)
    securityKeyAckResolverRef.current?.(ok)
    securityKeyAckResolverRef.current = undefined
  }, [])
  // If the screen unmounts while the gate is pending, treat teardown as a decline
  // so the suspended createAccount aborts cleanly instead of hanging on a
  // never-resolved promise (orphan passkey only — harmless).
  useEffect(() => {
    return () => {
      securityKeyAckResolverRef.current?.(false)
      securityKeyAckResolverRef.current = undefined
    }
  }, [])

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

  // Passkey creation + tag claim. Reached via "Let's go" on a fresh install,
  // and via shake-to-create (below) when saved logins exist. A half-finished
  // attempt (passkey created, claim failed) resumes through accountRef instead
  // of minting a second passkey.
  const startCreationFlow = useCallback(async () => {
    // Synchronous re-entry guard: `phase` is async React state, so two fast taps
    // could both pass the handlers' phase check and start two creates (two passkeys
    // + a clobbered single-slot warning-gate resolver). Fence them deterministically.
    if (inFlightCreateRef.current) return
    inFlightCreateRef.current = true
    setErrorMessage("")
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
        account = await createAccount(false, AUTH_TYPE.WEB_AUTHN, () => {}, `@${tagToClaim}`, undefined, {
          mode: createModeRef.current,
          onSecurityKeyDetected,
        })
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
      if (err instanceof Error && err.name === "SecurityKeyWarningDeclined") {
        // User declined the no-backup warning — silent reset; the un-committed
        // passkey is a harmless orphan (recoverable by logging in).
        setPhase("idle")
        return
      }
      const fallback = accountRef.current ? "Could not claim your tag" : "Account creation failed"
      setErrorMessage(err instanceof Error ? err.message : fallback)
      setPhase("idle")
    } finally {
      inFlightCreateRef.current = false
    }
  }, [createAccount, registerAvailableTag, usertag, onSecurityKeyDetected])

  const handleLetsGo = useCallback(async () => {
    if (phase !== "idle") return
    setErrorMessage("")
    // Saved logins exist: "Let's go" means "log back in" — open the account
    // picker instead of creating a fresh passkey. (accountRef is only set by
    // the creation flow, which the button can't reach while accounts are
    // saved, but guard anyway so a half-finished creation retry keeps
    // creating.)
    if (savedAccounts.length > 0 && !accountRef.current) {
      setPhase("chooseAccount")
      return
    }
    // "Let's go" presents the COMBINED sheet (platform passkey + security key) on
    // iOS 26.4+, so the user can pick either in one popup; platform-only below.
    createModeRef.current = isSecurityKeyPrfSupported() ? "combined" : "platform"
    await startCreationFlow()
  }, [phase, savedAccounts, startCreationFlow])

  const handleCreateWithSecurityKey = useCallback(async () => {
    if (phase !== "idle") return
    setErrorMessage("")
    // Explicit fallback: force the security-key controller (kept until the
    // combined-create chooser is hardware-confirmed).
    createModeRef.current = "security-key"
    await startCreationFlow()
  }, [phase, startCreationFlow])

  // Private-beta escape hatch: with saved logins the welcome screen only
  // offers login, so fresh passkey creation is unreachable from the UI.
  // Shaking the device here starts it anyway (pre-empting the global
  // shake-to-reset prompt while this screen shows) so testers can exercise
  // the creation flow and switch between multiple passkeys.
  const handleShakeToCreate = useCallback(() => {
    if (phase !== "idle" && phase !== "chooseAccount") return
    // Same dispatch as "Let's go": a fresh create on iOS 26.4+ presents the
    // combined sheet (passkey + security key). Without this, shake-to-create fell
    // back to the stale default mode ("platform") and never offered the combined
    // chooser — the only create path when saved logins exist.
    createModeRef.current = isSecurityKeyPrfSupported() ? "combined" : "platform"
    void startCreationFlow()
  }, [phase, startCreationFlow])

  useShakeOverride(step === "welcome" && savedAccounts.length > 0 ? handleShakeToCreate : null)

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

  // Escape hatch under the account picker: the identity map is a best-effort
  // breadcrumb, so a credential can exist on the device without an entry (the
  // Keychain write failed, or it predates the map). Logging in WITHOUT a
  // credentialId leaves the WebAuthn allowCredentials list empty, which makes
  // the iOS sheet list every passkey registered to the app — the user picks
  // the missing one there.
  const handleShowAllPasskeys = useCallback(async () => {
    if (phase !== "chooseAccount") return
    setErrorMessage("")
    setPhase("loggingIn")
    try {
      const account = await createAccount(true, AUTH_TYPE.WEB_AUTHN, () => {})
      if (!account) throw new Error("Could not log in to this account")

      // Recover the picked credential's usertag: the saved list first (the
      // map may know the ADDRESS under another credential), then a gateway
      // reverse lookup. Best-effort — without a tag the user still lands
      // home, where identity hydration retries the lookup.
      const l2Address = account.getAddress().toString()
      let usertag = savedAccounts.find((a) => a.l2Address === l2Address.toLowerCase())?.usertag
      if (!usertag) {
        try {
          const tagService = new TagService(ENS_GATEWAY_URL)
          usertag = (await tagService.resolveOwner(l2Address)).tag ?? undefined
        } catch (err) {
          console.warn("[Onboarding] reverse tag lookup failed:", err)
        }
      }

      if (usertag) {
        await recordCurrentWalletIdentityTag({ l2Address, tag: usertag })
        // createAccount stored a placeholder account name (the tag wasn't
        // known before the user picked a credential). Patch it so a future
        // signing-key rotation labels its replacement passkey "@<tag>".
        try {
          const storage = AccountStorage.get()
          const stored = await storage.getAccount()
          if (stored) await storage.updateAccount({ ...stored, name: `@${usertag}` })
        } catch (err) {
          console.warn("[Onboarding] failed to rename account after login:", err)
        }
      }
      // Heal the map — this credential missing from it is the reason this
      // path exists.
      await recordPasskeyIdentityMapping({ l2Address, usertag })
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
  }, [phase, createAccount, savedAccounts, router])

  // Fresh-device security-key recovery (welcome screen, empty synced map). Like
  // "Show all passkeys" but routes the assertion to the hardware key via the
  // security-key hint. The same-Apple-ID case recovers from the picker instead.
  const handleRecoverWithSecurityKey = useCallback(async () => {
    if (phase !== "idle") return
    setErrorMessage("")
    setPhase("loggingIn")
    try {
      // Recovery presents a combined sheet and reads the type back from the
      // resolved credential (U4) — no input hint needed; this entry is just the
      // fresh-device path when the synced map is empty.
      const account = await createAccount(true, AUTH_TYPE.WEB_AUTHN, () => {})
      if (!account) throw new Error("Could not recover with this security key")

      const l2Address = account.getAddress().toString()
      let usertag = savedAccounts.find((a) => a.l2Address === l2Address.toLowerCase())?.usertag
      if (!usertag) {
        try {
          const tagService = new TagService(ENS_GATEWAY_URL)
          usertag = (await tagService.resolveOwner(l2Address)).tag ?? undefined
        } catch (err) {
          console.warn("[Onboarding] reverse tag lookup failed:", err)
        }
      }
      if (usertag) {
        await recordCurrentWalletIdentityTag({ l2Address, tag: usertag })
        try {
          const storage = AccountStorage.get()
          const stored = await storage.getAccount()
          if (stored) await storage.updateAccount({ ...stored, name: `@${usertag}` })
        } catch (err) {
          console.warn("[Onboarding] failed to rename account after recovery:", err)
        }
      }
      await recordPasskeyIdentityMapping({ l2Address, usertag })
      router.replace("/(tabs)")
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Could not recover with your security key")
      setPhase("idle")
    }
  }, [phase, createAccount, savedAccounts, router])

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
          securityKeySupported={isSecurityKeyPrfSupported()}
          showSecurityKeyWarning={showSecurityKeyWarning}
          onLetsGo={handleLetsGo}
          onSelectAccount={handleSelectAccount}
          onDismissAccountPicker={handleDismissAccountPicker}
          onShowAllPasskeys={handleShowAllPasskeys}
          onCreateWithSecurityKey={handleCreateWithSecurityKey}
          onRecoverWithSecurityKey={handleRecoverWithSecurityKey}
          onSecurityKeyWarningAck={() => resolveSecurityKeyWarning(true)}
          onSecurityKeyWarningDecline={() => resolveSecurityKeyWarning(false)}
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
