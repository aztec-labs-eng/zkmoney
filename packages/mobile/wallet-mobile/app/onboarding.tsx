import React, { useCallback, useEffect, useRef, useState } from "react"
import { View, StyleSheet, Linking } from "react-native"
import { useLocalSearchParams, useRouter } from "expo-router"
import { AccountStorage, normalizeTag, useAccountContext } from "@obsidion/front-core"
import { AUTH_TYPE } from "@obsidion/sdk"
import {
  NativeOnboardingV3TutorialView,
  NativeOnboardingV3WelcomeView,
  OnboardingV3Phase,
  OnboardingV3WelcomeVariant,
} from "../modules/native-ui"
import { WAITLIST_URL } from "../src/config"
import { recordPasskeyIdentityMapping } from "../src/platform/passkey/passkeyIdentityMapping"
import { PasskeyIdentityMapStore } from "../src/platform/passkey/PasskeyIdentityMapStore"
import { isSecurityKeyPrfSupported } from "../src/platform/passkey/prfOsFloor"
import { recordCurrentWalletIdentityTag } from "../src/profile/currentWalletIdentity"
import { writeRestoreMarker } from "../src/migration/restoreMarker"
import { generate } from "random-words"
import { useOxideAccountRegistration } from "../src/hooks/useOxideAccountRegistration"
import { isTagRegisteredOnRegistry } from "../src/platform/oxide/registryTagResolution"
import { useShakeOverride } from "../src/hooks/useShakeToReset"
import { claimRandomTag, resolveAvailableTag } from "../src/onboarding/claimRandomTag"
import { logUnknownProvider, resolveCreateError } from "../src/onboarding/resolveCreateError"
import { resolveOxideRegistrationError } from "../src/onboarding/resolveOxideRegistrationError"
import { logger } from "@/utils/logger"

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
  const registerOxideAccount = useOxideAccountRegistration()
  // `replay=tutorial` (Profile > "Show onboarding again") jumps a logged-in
  // user straight to the tutorial slides; the welcome step (account
  // creation/login) is never replayed. `tag` personalizes the slides.
  const params = useLocalSearchParams<{ replay?: string; tag?: string }>()
  const isReplay = params.replay === "tutorial"
  const [step, setStep] = useState<Step>(isReplay ? "tutorial" : "welcome")
  const [phase, setPhase] = useState<OnboardingV3Phase>("idle")
  // TODO: select "waitlist" when the user has no usertag claimed from their X
  // handle (once usertags come from X instead of being randomly generated).
  // Until then the create-account variant is always shown.
  const [variant] = useState<OnboardingV3WelcomeVariant>("createAccount")
  const [errorMessage, setErrorMessage] = useState("")
  const [usertag, setUsertag] = useState(() =>
    isReplay && typeof params.tag === "string" && params.tag ? params.tag : generateRandomTag(),
  )
  // Tag of the account being logged into, shown on the "You're almost in"
  // progress sheet (a picked saved account or a manually-typed tag).
  const [loginUsertag, setLoginUsertag] = useState("")
  const [savedAccounts, setSavedAccounts] = useState<SavedAccount[]>([])
  // Survives a failed tag claim so retrying "Get started" skips passkey creation.
  const accountRef = useRef<Awaited<ReturnType<typeof createAccount>>>(undefined)
  // Remembers the manually-typed tag so "Claim your tag" on the no-account
  // sheet can seed creation with it.
  const typedTagRef = useRef("")
  // Synchronous re-entry guard for the create flow — `phase` is async React state,
  // so a fast double-tap could otherwise start two creates (two passkeys + a
  // clobbered single-slot warning-gate resolver).
  const inFlightCreateRef = useRef(false)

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
        logger.warn("[Onboarding] failed to load saved accounts:", err)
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
    // Synchronous re-entry guard: `phase` is async React state, so two fast taps
    // could both pass the handlers' phase check and start two creates. Fence them
    // deterministically.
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
        // passkeys can't be renamed after creation. Availability is read from
        // the oxide Registry (null userByNameHash = free).
        tagToClaim = await resolveAvailableTag({
          preferredTag: usertag,
          isTaken: (tag) => isTagRegisteredOnRegistry(tag),
          generateTag: generateRandomTag,
        })
        if (tagToClaim !== usertag) setUsertag(tagToClaim)
        // Present the COMBINED sheet (platform passkey + security key) on iOS
        // 26.4+ so the user can pick either in one popup; platform-only below.
        // useAccount detects the chosen authenticator from the resulting
        // credential and gates a security key behind onSecurityKeyDetected.
        account = await createAccount(false, AUTH_TYPE.WEB_AUTHN, () => {}, `@${tagToClaim}`, undefined, {
          mode: isSecurityKeyPrfSupported() ? "combined" : "platform",
          onSecurityKeyDetected,
        })
        if (!account) {
          setPhase("idle")
          return
        }
        accountRef.current = account
        setPhase("preparingWallet")
        // Seed the identity map with the address + credential pubkey now; the
        // usertag is added once the registration below confirms the claim.
        await recordPasskeyIdentityMapping({ l2Address: account.getAddress().toString() })
      }

      // Blocking registration on oxide's Registry — onboarding does not complete
      // without a claimed tag. Fresh random tags on a genuine "taken" (a
      // different claimant raced us between the availability probe and here;
      // rare, and the passkey label goes momentarily stale — harmless). The
      // account is passed explicitly: this closure predates the context update
      // that makes `obsidionAccount` visible to the registration hook.
      // `runOxideRegistration` re-derives the same account from the wallet
      // secret, so an interrupted attempt resumes here via accountRef (no second
      // passkey) and its own 409 / readUserAddress pre-checks (no duplicate claim).
      const freshAccount = account
      const l2Address = freshAccount.getAddress().toString()
      setPhase("registeringTag")
      try {
        const result = await claimRandomTag({
          preferredTag: tagToClaim,
          register: async (tag) => {
            const outcome = await registerOxideAccount(tag, freshAccount)
            return outcome.status === "registered"
              ? { status: "registered" as const, tag }
              : { status: "taken" as const }
          },
          generateTag: generateRandomTag,
        })
        if (result.status === "exhausted") {
          setErrorMessage("Could not find an available tag")
          setPhase("idle")
          return
        }
        // Recovery breadcrumbs — persist the claimed tag to BOTH the profile
        // store and the synced Keychain identity map so own-tag recovery works
        // offline (the recovery affordance depends on both being written here).
        await recordCurrentWalletIdentityTag({ l2Address, tag: result.tag })
        await recordPasskeyIdentityMapping({ l2Address, usertag: normalizeTag(result.tag) })
      } catch (err) {
        // Registration failures block onboarding with an actionable steer; the
        // passkey survives in accountRef so "Get started" resumes straight back
        // into registration (via the resume path above).
        setErrorMessage(resolveOxideRegistrationError(err))
        setPhase("idle")
        return
      }

      setStep("tutorial")
    } catch (err) {
      if (err instanceof Error && err.name === "SecurityKeyWarningDeclined") {
        // User declined the no-backup warning — silent reset; the un-committed
        // passkey is a harmless orphan (recoverable by logging in).
        setPhase("idle")
        return
      }
      // A PasskeyCreateError (unsupported provider / security key / no-PRF /
      // internal) is mapped to kind-specific steering copy; a cancelled sheet is
      // silent (mirrors the login/recover catches); the actionable iOS-floor /
      // deploy messages pass through verbatim. (See resolveCreateError.)
      logUnknownProvider(err) // device-local breadcrumb for an unmapped provider AAGUID
      const outcome = resolveCreateError(err, "Account creation failed")
      if (outcome.kind === "message") setErrorMessage(outcome.text)
      setPhase("idle")
    } finally {
      inFlightCreateRef.current = false
    }
  }, [createAccount, registerOxideAccount, usertag, onSecurityKeyDetected])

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
      logger.warn("[Onboarding] failed to open waitlist URL:", err)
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
        // A mutable object (not a reassigned `let`): TS invalidates property-access
        // narrowing across the createAccount call boundary, so reads below aren't
        // wrongly narrowed to the initial "canonical".
        const matched = { kind: "canonical" as "canonical" | "frozen", version: 0 }
        const account = await createAccount(
          true,
          AUTH_TYPE.WEB_AUTHN,
          () => {},
          `@${acct.usertag}`,
          acct.credentialId,
          {
            onGenerationMatched: (kind, version) => {
              matched.kind = kind
              matched.version = version
            },
          },
        )
        if (!account) throw new Error("Could not log in to this account")

        const l2Address = account.getAddress().toString()
        // The MSK Keychain slot is single + device-local: a credential created
        // under an older, since-overwritten MSK derives a different address —
        // block rather than land in the wrong account. A FROZEN restore is the
        // one expected mismatch (the stored address is v4-class, the new account
        // is v5), so skip the equality there; the recovery selector already
        // proved the key opens the stored v4 account.
        if (matched.kind !== "frozen" && acct.l2Address && l2Address.toLowerCase() !== acct.l2Address) {
          throw new Error("Couldn't log in to this account on this device")
        }

        // A frozen restore has no local v4 store (cache-cleared/reinstalled), so
        // leave a marker keyed by the new v5 address — migration detection reads it
        // in place of the missing store file.
        if (matched.kind === "frozen") {
          await writeRestoreMarker(l2Address, {
            frozenRollupVersion: matched.version,
            v4L2Address: acct.l2Address ?? "",
            at: Date.now(),
          })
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
  // registered to the app — the user picks the missing one there. On iOS 26.4+
  // useAccount presents the combined sheet and reads the authenticator type
  // back from the resolved credential, so a security-key wallet recovers here
  // too (no separate "recover with security key" affordance needed).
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
      const matched = { kind: "canonical" as "canonical" | "frozen", version: 0 }
      const account = await createAccount(true, AUTH_TYPE.WEB_AUTHN, () => {}, undefined, undefined, {
        onGenerationMatched: (kind, version) => {
          matched.kind = kind
          matched.version = version
        },
      })
      if (!account) throw new Error("Could not log in to this account")

      // Recover the picked credential's usertag from the saved list (the map
      // may know the ADDRESS under another credential). There is no reverse
      // lookup beyond it — the Registry stores only the one-way nameHash — so
      // on a miss the user lands home tag-less and the profile re-enter/verify
      // affordance is the recovery path for a remembered tag.
      const l2Address = account.getAddress().toString()
      // A frozen restore reached via this (no-identity-map) path still needs the
      // migration marker, or the exit is undiscoverable. Tag re-point degrades to
      // the profile re-enter affordance below (a frozen match's v5 address won't
      // match the v4-class saved l2Address, so the tag lookup misses by design).
      if (matched.kind === "frozen") {
        await writeRestoreMarker(l2Address, {
          frozenRollupVersion: matched.version,
          v4L2Address: "",
          at: Date.now(),
        })
      }
      const usertag = savedAccounts.find((a) => a.l2Address === l2Address.toLowerCase())?.usertag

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
          logger.warn("[Onboarding] failed to rename account after login:", err)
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
    // Replay was pushed over Profile — pop back rather than resetting to Home.
    if (isReplay) router.back()
    else router.replace("/(tabs)")
  }, [isReplay, router])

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
          showSecurityKeyWarning={showSecurityKeyWarning}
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
          onSecurityKeyWarningAck={() => resolveSecurityKeyWarning(true)}
          onSecurityKeyWarningDecline={() => resolveSecurityKeyWarning(false)}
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
