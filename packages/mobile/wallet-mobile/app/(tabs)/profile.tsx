import React, { useCallback, useEffect, useMemo, useReducer, useRef } from "react"
import { Alert, AppState, AppStateStatus, Linking, StyleSheet, View } from "react-native"
import { Buffer } from "buffer"
import { useAccountContext, TagService, normalizeTag } from "@obsidion/front-core"

import { signTagUpdate, computeUpdateMessage } from "../../src/utils/tagAuth"
import { TagAttestService } from "../../src/backend/TagAttestService"
import { classifyTagError } from "../../src/profile/classifyTagError"
import { ENS_GATEWAY_URL } from "../../src/config"

import {
  NativeProfileTabView,
  NativeSecurityPrivacyView,
  NativeAccountPrivacyView,
  NativeEditTagSheetView,
  NativeEmailAuthSheetView,
} from "../../modules/native-ui"
import type {
  ProfileOpenExternalUrlKind,
  SecurityItemKey,
} from "../../modules/native-ui"
import {
  useUserProfile,
  computeSecurityHasIssues,
} from "../../src/profile/useUserProfile"
import { INITIAL_PROFILE_STATE, profileReducer } from "../../src/profile/profileReducer"
import { sanitizeRecoveryStatus } from "../../src/profile/sanitizeRecoveryStatus"
import { maskedEmail } from "../../src/profile/maskedEmail"
import { PROFILE_EXTERNAL_URLS } from "../../src/config"
import { useBottomSheet } from "../../src/contexts/BottomSheetContext"
import type { UserProfile } from "../../src/profile/types"

// ─── Route ──────────────────────────────────────────────────────────────────
// `UserProfileProvider` is mounted at `(tabs)/_layout.tsx` so every tab
// (Payments → SendFundsLinkNative → useSenderIdentity, etc.) can read profile
// state without each route having to re-wrap.

export default function ProfileTabRoute() {
  return <ProfileTabContent />
}

function ProfileTabContent() {
  const [state, dispatch] = useReducer(profileReducer, INITIAL_PROFILE_STATE)
  const { profile, loading, save } = useUserProfile()
  const { setTabBarHidden } = useBottomSheet()
  const { recoverSigningKey, obsidionAccount, getSecretKey } = useAccountContext()

  // Single-writer tab-bar sync — reset on unmount/blur-equivalent.
  useEffect(() => {
    const shouldHide = state.route !== "root" || state.activeSheet !== "none"
    setTabBarHidden(shouldHide)
    return () => setTabBarHidden(false)
  }, [state.route, state.activeSheet, setTabBarHidden])

  const handleNotificationsToggle = useCallback(
    async (event: { nativeEvent: { enabled: boolean } }) => {
      const newValue = event.nativeEvent.enabled
      try {
        await save({ notificationsEnabled: newValue })
        Alert.alert("Saved", "Settings will sync on next app start")
      } catch (err) {
        Alert.alert(
          "Couldn't save",
          err instanceof Error ? err.message : "Please try again",
        )
      }
    },
    [save],
  )

  const handleOpenExternalUrl = useCallback(
    async (event: { nativeEvent: { kind: ProfileOpenExternalUrlKind } }) => {
      const url = PROFILE_EXTERNAL_URLS[event.nativeEvent.kind]
      try {
        const supported = await Linking.canOpenURL(url)
        if (!supported) {
          Alert.alert("Can't open link", url)
          return
        }
        await Linking.openURL(url)
      } catch {
        Alert.alert("Can't open link", url)
      }
    },
    [],
  )

  const handleShowTagQR = useCallback(() => {
    Alert.alert("Coming soon", "QR sharing isn't available yet")
  }, [])

  const handleReferralTap = useCallback(() => {
    Alert.alert("Coming soon", "Referral rewards aren't available yet")
  }, [])

  const handleAccountPrivacyTap = useCallback(() => {
    dispatch({ type: "NAVIGATE", to: "account" })
  }, [])

  const handleSecurityPrivacyTap = useCallback(() => {
    dispatch({ type: "NAVIGATE", to: "security" })
  }, [])

  const handleBack = useCallback(() => {
    dispatch({ type: "NAVIGATE", to: "root" })
  }, [])

  // ─── Security item taps ────────────────────────────────────────────────────

  const handleRecoverSigningKey = useCallback(async () => {
    dispatch({ type: "RECOVER_KEY_START" })
    try {
      const success = await recoverSigningKey((status) => {
        dispatch({ type: "RECOVER_KEY_STATUS", message: sanitizeRecoveryStatus(status) })
      })
      dispatch({ type: "RECOVER_KEY_DONE", success })
      if (success) {
        Alert.alert("Success", "Signing key recovery complete")
      } else {
        Alert.alert("Recovery failed", "Please try again.")
      }
    } catch (err) {
      dispatch({ type: "RECOVER_KEY_DONE", success: false })
      const msg = sanitizeRecoveryStatus(
        `Recovery failed: ${err instanceof Error ? err.message : "Unknown error"}`,
      )
      Alert.alert("Recovery failed", msg)
    }
  }, [recoverSigningKey])

  const handleSecurityItemTap = useCallback(
    (event: { nativeEvent: { key: SecurityItemKey } }) => {
      switch (event.nativeEvent.key) {
        case "signing-key":
          if (!state.recoveringSigningKey) void handleRecoverSigningKey()
          return
        case "email":
          dispatch({ type: "OPEN_SHEET", kind: "emailAuth" })
          return
        case "passkey":
          Alert.alert("Coming soon", "Passkey management isn't available yet")
          return
        case "secret-key":
          Alert.alert("Coming soon", "Account backup isn't available yet")
          return
        case "biometrics":
          // Biometrics is driven by its toggle; tapping the row is a no-op.
          return
      }
    },
    [handleRecoverSigningKey, state.recoveringSigningKey],
  )

  const handleBiometricsToggle = useCallback(() => {
    Alert.alert(
      "Biometrics",
      "Biometrics are tied to your device's Face ID / Touch ID and can be managed in iOS Settings.",
    )
  }, [])

  const handleBackupAccountTap = useCallback(() => {
    Alert.alert("Coming soon", "Account backup isn't available yet")
  }, [])

  // ─── Account & Privacy handlers ────────────────────────────────────────────

  const handleEditAvatar = useCallback(() => {
    Alert.alert("Coming soon", "Avatar upload isn't available yet")
  }, [])

  const handleEditTag = useCallback(() => {
    dispatch({ type: "OPEN_SHEET", kind: "editTag" })
  }, [])

  const handleEditEmail = useCallback(() => {
    dispatch({ type: "OPEN_SHEET", kind: "emailAuth" })
  }, [])

  const handleZkPassportTap = useCallback(() => {
    Alert.alert("Coming soon", "ZKPassport verification isn't available yet")
  }, [])

  const handleLinkXAccount = useCallback(() => {
    Alert.alert("Coming soon", "X linking isn't available yet")
  }, [])

  const handleUnlinkXAccount = useCallback(() => {
    Alert.alert("Coming soon", "X linking isn't available yet")
  }, [])

  // ─── EditTagSheet: submit pipeline + AppState watchdog ─────────────────────

  const submitStartedAtRef = useRef<number | null>(null)

  const handleDismissSheet = useCallback(() => {
    dispatch({ type: "DISMISS_SHEET" })
  }, [])

  const handleEditTagSubmit = useCallback(
    async (event: { nativeEvent: { tag: string } }) => {
      if (!profile || !obsidionAccount) {
        dispatch({ type: "TAG_SUBMIT_ERROR", message: "Account not ready" })
        return
      }
      const oldTag = profile.identity.tag
      if (!oldTag) {
        dispatch({ type: "TAG_SUBMIT_ERROR", message: "No tag to edit — claim one first" })
        return
      }
      const newTag = normalizeTag(event.nativeEvent.tag)
      if (!newTag) {
        dispatch({ type: "TAG_SUBMIT_ERROR", message: "Please enter a valid tag" })
        return
      }

      const l2Address = obsidionAccount.getAddress().toString()
      dispatch({ type: "TAG_SUBMIT_START" })
      submitStartedAtRef.current = Date.now()

      try {
        const secretKey = await getSecretKey()
        if (!secretKey) throw new Error("Secret key not available")
        const { signature } = await signTagUpdate(secretKey, oldTag, newTag, l2Address)

        // App Attest assertion — required for attested accounts in production.
        const tagAttest = new TagAttestService()
        const msgHash = computeUpdateMessage(oldTag, newTag, l2Address)
        const attest = await tagAttest
          .generateTagAssertion(Buffer.from(msgHash))
          .catch(() => ({} as { attestAssertion?: string; attestKeyId?: string }))

        const tagService = new TagService(ENS_GATEWAY_URL)
        await tagService.updateTag(
          oldTag,
          newTag,
          l2Address,
          signature,
          attest.attestAssertion,
          attest.attestKeyId,
        )

        await save({ tag: newTag })
        submitStartedAtRef.current = null
        dispatch({ type: "TAG_SUBMIT_SUCCESS" })
        Alert.alert("Tag updated", `Your tag is now @${newTag}`)
      } catch (err) {
        submitStartedAtRef.current = null
        dispatch({ type: "TAG_SUBMIT_ERROR", message: classifyTagError(err) })
      }
    },
    [profile, obsidionAccount, getSecretKey, save],
  )

  // Foreground watchdog: if AppState returns to 'active' and a tag submit has
  // been in flight > 10s, reset isSubmitting and surface an error. iOS may
  // suspend a backgrounded fetch indefinitely; without this, the sheet stays
  // stuck because onDismiss is gated by !isSubmitting.
  useEffect(() => {
    const WATCHDOG_MS = 10_000
    const sub = AppState.addEventListener("change", (status: AppStateStatus) => {
      if (status !== "active") return
      const startedAt = submitStartedAtRef.current
      if (!startedAt) return
      if (Date.now() - startedAt < WATCHDOG_MS) return
      if (!state.editTagState.isSubmitting) return
      submitStartedAtRef.current = null
      dispatch({
        type: "TAG_SUBMIT_ERROR",
        message: "Couldn't confirm your update — please check your tag",
      })
    })
    return () => sub.remove()
  }, [state.editTagState.isSubmitting])

  const handleDiscoverabilityToggle = useCallback(
    async (event: { nativeEvent: { enabled: boolean } }) => {
      const newValue = event.nativeEvent.enabled
      try {
        await save({ discoverable: newValue })
        Alert.alert("Saved", "Settings will sync on next app start")
      } catch (err) {
        Alert.alert(
          "Couldn't save",
          err instanceof Error ? err.message : "Please try again",
        )
      }
    },
    [save],
  )

  const handleEmailAuthSubmit = useCallback(
    (event: { nativeEvent: { email: string } }) => {
      const email = event.nativeEvent.email.trim()
      // Minimal RFC-5322-ish check; full verification lives in the backend session.
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        dispatch({ type: "EMAIL_SUBMIT_ERROR", message: "Please enter a valid email" })
        return
      }
      dispatch({ type: "EMAIL_SUBMIT_SUCCESS" })
      Alert.alert("Coming soon", "Email verification isn't available yet")
    },
    [],
  )

  // Until the UserProfile loads, we show the native view with safe defaults so
  // the tab is visually present immediately. The header renders a "Claim"
  // CTA when tag is absent — the same visual we'd show during loading.
  const tag = profile?.identity.tag
  const referral = profile?.referral
  const notificationsEnabled = profile?.notifications.enabled ?? false
  const appVersion = profile?.appInfo.version ?? ""
  const securityHasIssues = profile ? computeSecurityHasIssues(profile) : false

  const { authenticationItemsJson, backupItemsJson, securityLevel } = useMemo(
    () => buildSecurityItems(profile),
    [profile],
  )

  return (
    <View style={styles.container}>
      <NativeProfileTabView
        style={[styles.layer, { zIndex: 1 }]}
        visible={state.route === "root"}
        pointerEvents={
          state.route === "root" && state.activeSheet === "none" ? "auto" : "none"
        }
        tag={tag}
        referralEnabled={referral?.enabled ?? false}
        referralAmountLabel={referral?.amountLabel ?? ""}
        referralPerInviteLabel={referral?.perInviteLabel ?? ""}
        notificationsEnabled={notificationsEnabled}
        appVersion={appVersion}
        securityHasIssues={securityHasIssues}
        onShowTagQR={handleShowTagQR}
        onReferralTap={handleReferralTap}
        onAccountPrivacyTap={handleAccountPrivacyTap}
        onSecurityPrivacyTap={handleSecurityPrivacyTap}
        onNotificationsToggle={handleNotificationsToggle}
        onOpenExternalUrl={handleOpenExternalUrl}
      />

      <NativeSecurityPrivacyView
        style={[styles.layer, { zIndex: 1 }]}
        visible={state.route === "security"}
        pointerEvents={
          state.route === "security" && state.activeSheet === "none" ? "auto" : "none"
        }
        level={securityLevel}
        authenticationItems={authenticationItemsJson}
        backupItems={backupItemsJson}
        isRecovering={state.recoveringSigningKey}
        recoveryStatus={state.recoveryStatus}
        onBack={handleBack}
        onItemTap={handleSecurityItemTap}
        onBiometricsToggle={handleBiometricsToggle}
        onBackupAccountTap={handleBackupAccountTap}
      />

      <NativeAccountPrivacyView
        style={[styles.layer, { zIndex: 1 }]}
        visible={state.route === "account"}
        pointerEvents={
          state.route === "account" && state.activeSheet === "none" ? "auto" : "none"
        }
        tag={profile?.identity.tag}
        emailMasked={maskedEmail(profile?.identity.email)}
        zkPassportState={profile?.identity.zkPassportState ?? "unverified"}
        xAccountState={profile?.identity.xAccountState ?? "unlinked"}
        xHandle={profile?.identity.xHandle}
        discoverable={profile?.visibility.discoverable ?? false}
        onBack={handleBack}
        onEditAvatar={handleEditAvatar}
        onEditTag={handleEditTag}
        onEditEmail={handleEditEmail}
        onZkPassportTap={handleZkPassportTap}
        onLinkXAccount={handleLinkXAccount}
        onUnlinkXAccount={handleUnlinkXAccount}
        onDiscoverabilityToggle={handleDiscoverabilityToggle}
      />

      <NativeEditTagSheetView
        style={[styles.layer, { zIndex: 99 }]}
        visible={state.activeSheet === "editTag"}
        pointerEvents={state.activeSheet === "editTag" ? "auto" : "none"}
        initialTag={profile?.identity.tag ?? ""}
        isSubmitting={state.editTagState.isSubmitting}
        errorMessage={state.editTagState.errorMessage ?? ""}
        onDismiss={handleDismissSheet}
        onSubmit={handleEditTagSubmit}
      />

      <NativeEmailAuthSheetView
        style={[styles.layer, { zIndex: 99 }]}
        visible={state.activeSheet === "emailAuth"}
        pointerEvents={state.activeSheet === "emailAuth" ? "auto" : "none"}
        initialEmail={profile?.identity.email ?? ""}
        isSubmitting={state.emailAuthState.isSubmitting}
        errorMessage={state.emailAuthState.errorMessage ?? ""}
        onDismiss={handleDismissSheet}
        onSubmit={handleEmailAuthSubmit}
      />


      {/* `loading` state is reserved — visual loading treatment lands in Unit 3. */}
      {!loading && null}
    </View>
  )
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#070707",
  },
  layer: {
    ...StyleSheet.absoluteFillObject,
  },
})

// ─── Helpers ────────────────────────────────────────────────────────────────


/**
 * Serialises the security-item arrays for the Swift side. We flatten
 * `UserProfileSecurity` into two ordered arrays matching the Figma layout.
 * Biometrics is the only row with a toggle in Session 1.
 */
function buildSecurityItems(profile: UserProfile | undefined): {
  authenticationItemsJson: string
  backupItemsJson: string
  securityLevel: "low" | "medium" | "high"
} {
  if (!profile) {
    return {
      authenticationItemsJson: "[]",
      backupItemsJson: "[]",
      securityLevel: "low",
    }
  }
  const { security } = profile
  const auth = [
    {
      key: "passkey",
      needsAttention: security.passkey.needsAttention,
    },
    {
      key: "email",
      needsAttention: security.email.needsAttention,
    },
    {
      key: "biometrics",
      needsAttention: security.biometrics.needsAttention,
      toggleable: true,
      toggleValue: security.biometrics.enrolled ?? true,
    },
  ]
  const backup = [
    {
      key: "secret-key",
      needsAttention: security.secretKeyBackup.needsAttention,
    },
    {
      key: "signing-key",
      needsAttention: security.signingKeyBackup.needsAttention,
    },
  ]
  return {
    authenticationItemsJson: JSON.stringify(auth),
    backupItemsJson: JSON.stringify(backup),
    securityLevel: security.level,
  }
}
