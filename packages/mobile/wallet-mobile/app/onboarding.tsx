import React, { useCallback, useEffect, useRef, useState } from "react"
import { View, StyleSheet, Linking } from "react-native"
import { useRouter } from "expo-router"
import { AccountStorage, TagService, useAccountContext } from "@obsidion/front-core"
import { AUTH_TYPE } from "@obsidion/sdk"
import {
  NativeOnboardingV3TutorialView,
  NativeOnboardingV3WelcomeView,
  OnboardingV3Phase,
  OnboardingV3WelcomeVariant,
} from "../modules/native-ui"
import { ENS_GATEWAY_URL, WAITLIST_URL } from "../src/config"
import { TagAttestService } from "../src/platform/TagAttestService"
import { recordPasskeyIdentityMapping } from "../src/platform/passkey/passkeyIdentityMapping"
import { PasskeyIdentityMapStore } from "../src/platform/passkey/PasskeyIdentityMapStore"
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
  // TODO: select "waitlist" when the user has no usertag claimed from their X
  // handle (once usertags come from X instead of being randomly generated).
  // Until then the create-account variant is always shown.
  const [variant] = useState<OnboardingV3WelcomeVariant>("createAccount")
  const [errorMessage, setErrorMessage] = useState("")
  const [usertag, setUsertag] = useState(generateRandomTag)
  // Tag of the account being logged into, shown on the "You're almost in"
  // progress sheet (a picked saved account or a manually-typed tag).
  const [loginUsertag, setLoginUsertag] = useState("")
  const [savedAccounts, setSavedAccounts] = useState<SavedAccount[]>([])
  // Survives a failed tag claim so retrying "Get started" skips passkey creation.
  const accountRef = useRef<Awaited<ReturnType<typeof createAccount>>>(undefined)
  // Remembers the manually-typed tag so "Claim your tag" on the no-account
  // sheet can seed creation with it.
  const typedTagRef = useRef("")

  // Saved logins from the iCloud-synced Keychain passkey-identity map, newest
  // first. Non-empty makes "Get started" open the log-in picker instead of the
  // create-account explainer.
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

  // Passkey creation + tag claim. Reached via the explainer sheet's "Create
  // account" button on a fresh install, and via shake-to-create (below) when
  // saved logins exist. A half-finished attempt (passkey created, claim failed)
  // resumes through accountRef instead of minting a second passkey.
  const startCreationFlow = useCallback(async () => {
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
  }, [createAccount, registerAvailableTag, usertag])

  const handleLetsGo = useCallback(async () => {
    if (phase !== "idle") return
    setErrorMessage("")
    // Saved logins exist: "Get started" means "log back in" — open the account
    // picker instead of creating a fresh passkey. (accountRef is only set by
    // the creation flow, which the button can't reach while accounts are
    // saved, but guard anyway so a half-finished creation retry keeps
    // creating.)
    if (savedAccounts.length > 0 && !accountRef.current) {
      setPhase("chooseAccount")
      return
    }
    // Resume a half-finished creation (passkey already minted, claim failed)
    // straight away — the explainer is only for the first attempt.
    if (accountRef.current) {
      await startCreationFlow()
      return
    }
    // Fresh creation: show the explainer sheet first. Its "Create account"
    // button (handleCreateAccount) is what actually starts passkey creation.
    setPhase("introCreate")
  }, [phase, savedAccounts, startCreationFlow])

  const handleCreateAccount = useCallback(async () => {
    if (phase !== "introCreate") return
    await startCreationFlow()
  }, [phase, startCreationFlow])

  // Waitlist variant: "Join waitlist" opens the external signup page.
  const handleJoinWaitlist = useCallback(() => {
    void Linking.openURL(WAITLIST_URL).catch((err) => {
      console.warn("[Onboarding] failed to open waitlist URL:", err)
    })
  }, [])

  // Waitlist variant: "I already have an account / Log in" opens the manual-tag
  // entry sheet (there's no random tag to "Get started" with here).
  const handleLogIn = useCallback(() => {
    if (phase !== "idle") return
    setErrorMessage("")
    setPhase("typeTag")
  }, [phase])

  // Private-beta escape hatch: with saved logins the welcome screen only
  // offers login, so fresh passkey creation is unreachable from the UI.
  // Shaking the device here starts it anyway (pre-empting the global
  // shake-to-reset prompt while this screen shows) so testers can exercise
  // the creation flow and switch between multiple passkeys.
  const handleShakeToCreate = useCallback(() => {
    if (phase !== "idle" && phase !== "chooseAccount") return
    void startCreationFlow()
  }, [phase, startCreationFlow])

  useShakeOverride(step === "welcome" && savedAccounts.length > 0 ? handleShakeToCreate : null)

  // Backdrop tap on a dismissible sheet (account picker, create-account
  // explainer, manual-tag entry, or no-account-found) returns to the bare
  // welcome screen.
  const handleDismissSheet = useCallback(() => {
    if (
      phase === "chooseAccount" ||
      phase === "introCreate" ||
      phase === "typeTag" ||
      phase === "noAccountFound"
    ) {
      setPhase("idle")
    }
  }, [phase])

  // Log in with a known saved account (credentialId + tag). Shared by the
  // picker rows and the manual-tag entry. `cancelPhase` is where a cancelled
  // passkey prompt returns (back to the originating sheet).
  const loginToSavedAccount = useCallback(
    async (acct: SavedAccount, cancelPhase: OnboardingV3Phase) => {
      setErrorMessage("")
      setLoginUsertag(acct.usertag)
      setPhase("loggingIn")
      try {
        // "@<tag>" as account name: no passkey is created on login, but the
        // stored name is what a future signing-key rotation labels its
        // replacement passkey with.
        const account = await createAccount(
          true,
          AUTH_TYPE.WEB_AUTHN,
          () => {},
          `@${acct.usertag}`,
          acct.credentialId,
        )
        if (!account) throw new Error("Could not log in to this account")

        // The MSK Keychain slot is single + device-local: a credential created
        // under an older, since-overwritten MSK derives a different address.
        // Block rather than landing the user in the wrong account.
        const l2Address = account.getAddress().toString()
        if (acct.l2Address && l2Address.toLowerCase() !== acct.l2Address) {
          throw new Error("Couldn't log in to this account on this device")
        }

        await recordCurrentWalletIdentityTag({ l2Address, tag: acct.usertag })
        await recordPasskeyIdentityMapping({ l2Address, usertag: acct.usertag })
        router.replace("/(tabs)")
      } catch (err) {
        const message = err instanceof Error ? err.message : "Could not log in"
        if (/cancel/i.test(message)) {
          setPhase(cancelPhase)
          return
        }
        setErrorMessage(message)
        setPhase("idle")
      }
    },
    [createAccount, router],
  )

  const handleSelectAccount = useCallback(
    async (event: { nativeEvent: { usertag: string } }) => {
      const selected = savedAccounts.find((a) => a.usertag === event.nativeEvent.usertag)
      if (!selected || phase !== "chooseAccount") return
      await loginToSavedAccount(selected, "chooseAccount")
    },
    [savedAccounts, phase, loginToSavedAccount],
  )

  // "Type @tag manually" from the picker opens the manual-entry sheet.
  const handleTypeTagManually = useCallback(() => {
    if (phase !== "chooseAccount") return
    setErrorMessage("")
    setPhase("typeTag")
  }, [phase])

  // Manual-entry "Continue": look up a passkey for the typed tag, then log in
  // or show "No account found".
  const handleSubmitTag = useCallback(
    async (event: { nativeEvent: { tag: string } }) => {
      if (phase !== "typeTag") return
      const tag = event.nativeEvent.tag.trim().replace(/^@/, "")
      if (!tag) return
      typedTagRef.current = tag

      // STUB: resolving a passkey for an ARBITRARY typed tag is handled later.
      // For now we only match tags already known to this device's identity map;
      // anything else falls through to the "No account found" sheet.
      const match = savedAccounts.find((a) => a.usertag === tag)
      if (!match) {
        setErrorMessage("")
        setPhase("noAccountFound")
        return
      }
      await loginToSavedAccount(match, "typeTag")
    },
    [phase, savedAccounts, loginToSavedAccount],
  )

  // "Claim your tag" on the no-account sheet starts creation, seeding the
  // create flow with the typed tag (it's re-checked for availability there).
  const handleClaimTag = useCallback(() => {
    if (phase !== "noAccountFound") return
    setErrorMessage("")
    if (typedTagRef.current) setUsertag(typedTagRef.current)
    setPhase("introCreate")
  }, [phase])

  // Escape hatch under the account picker AND the manual-tag sheet: the
  // identity map is a best-effort breadcrumb, so a credential can exist on the
  // device without an entry (the Keychain write failed, or it predates the
  // map). Logging in WITHOUT a credentialId leaves the WebAuthn
  // allowCredentials list empty, which makes the iOS sheet list every passkey
  // registered to the app — the user picks the missing one there.
  const handleShowAllPasskeys = useCallback(async () => {
    // Reachable from both the picker ("chooseAccount") and the manual-tag
    // entry ("typeTag"); a cancelled prompt returns to whichever opened it.
    if (phase !== "chooseAccount" && phase !== "typeTag") return
    const fromPhase = phase
    setErrorMessage("")
    // The picked passkey is unknown until the user chooses, so no tag yet.
    setLoginUsertag("")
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
        setPhase(fromPhase)
        return
      }
      setErrorMessage(message)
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
          variant={variant}
          usertag={usertag}
          loginUsertag={loginUsertag}
          savedUsertags={savedAccounts.map((a) => a.usertag)}
          phase={phase}
          errorMessage={errorMessage}
          onLetsGo={handleLetsGo}
          onCreateAccount={handleCreateAccount}
          onJoinWaitlist={handleJoinWaitlist}
          onLogIn={handleLogIn}
          onSelectAccount={handleSelectAccount}
          onTypeTagManually={handleTypeTagManually}
          onSubmitTag={handleSubmitTag}
          onClaimTag={handleClaimTag}
          onDismissAccountPicker={handleDismissSheet}
          onShowAllPasskeys={handleShowAllPasskeys}
        />
      )}

      {step === "tutorial" && (
        <NativeOnboardingV3TutorialView
          style={StyleSheet.absoluteFill}
          usertag={usertag}
          onComplete={handleComplete}
        />
      )}
    </View>
  )
}
