import React, { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react"
import {
  ActivityIndicator,
  Alert,
  AppState,
  AppStateStatus,
  Linking,
  Share,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native"
import { useRouter } from "expo-router"
import * as Clipboard from "expo-clipboard"
import { useAccountContext, TagValidationError, normalizeTag, usageMetrics } from "@obsidion/front-core"

import { resetApp } from "../src/utils/resetApp"
import { resolveTagViaRegistry } from "../src/platform/oxide/registryTagResolution"

import {
  NativeProfileTabView,
  NativeSecurityPrivacyView,
  NativeAccountPrivacyView,
  NativeEditTagSheetView,
  NativeQRView,
} from "../modules/native-ui"
import { qrPayloadDisplayLabel } from "../src/utils/qrPayload"
import { useQRHandshakeShare } from "../src/hooks/useQRHandshakeShare"
import { useQRHandshakeScan } from "../src/hooks/useQRHandshakeScan"
import type {
  ProfileOpenExternalUrlKind,
  SecurityItemKey,
} from "../modules/native-ui"
import {
  useUserProfile,
  computeSecurityHasIssues,
} from "../src/profile/useUserProfile"
import { recordCurrentWalletIdentityTag } from "../src/profile/currentWalletIdentity"
import { recordPasskeyIdentityMapping } from "../src/platform/passkey/passkeyIdentityMapping"
import { INITIAL_PROFILE_STATE, profileReducer } from "../src/profile/profileReducer"
import { sanitizeRecoveryStatus } from "../src/profile/sanitizeRecoveryStatus"
import { maskedEmail } from "../src/profile/maskedEmail"
import { PROFILE_EXTERNAL_URLS } from "../src/config"
import { useBottomSheet } from "../src/contexts/BottomSheetContext"
import type { UserProfileSettings } from "../src/profile/types"
import { logger } from "@/utils/logger"

// ─── Route ──────────────────────────────────────────────────────────────────
// `UserProfileProvider` is mounted in root `_layout.tsx` (above MigrationMount)
// so tabs and migration reclaim can read profile state without re-wrapping.

export default function ProfileTabRoute() {
  return <ProfileTabContent />
}

function ProfileTabContent() {
  const [state, dispatch] = useReducer(profileReducer, INITIAL_PROFILE_STATE)
  const {
    profileSettings,
    loading,
    currentWalletIdentity,
    saveProfileSettings,
  } = useUserProfile()
  const { setTabBarHidden } = useBottomSheet()
  const { recoverSigningKey, obsidionAccount } = useAccountContext()
  const router = useRouter()

  /** Whether the user's QR-code sheet is currently presented. */
  const [qrVisible, setQrVisible] = useState(false)

  // Single-writer tab-bar sync — hide while a bottom sheet (e.g. EditTag)
  // OR the QR overlay is presented. Security/Account subpages keep the
  // tab bar visible per the screens-where-tab-bar-shows spec.
  useEffect(() => {
    const shouldHide = state.activeSheet !== "none" || qrVisible
    setTabBarHidden(shouldHide)
    return () => setTabBarHidden(false)
  }, [state.activeSheet, qrVisible, setTabBarHidden])

  const handleNotificationsToggle = useCallback(
    async (event: { nativeEvent: { enabled: boolean } }) => {
      const newValue = event.nativeEvent.enabled
      try {
        await saveProfileSettings({ notificationsEnabled: newValue })
        Alert.alert("Saved", "Settings will sync on next app start")
      } catch (err) {
        Alert.alert(
          "Couldn't save",
          err instanceof Error ? err.message : "Please try again",
        )
      }
    },
    [saveProfileSettings],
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

  // ─── QR sheet ────────────────────────────────────────────────────────────
  // Showing the QR mints a FRESH single-use handshake link
  // (`{tag}.zk.money/connect#<handle>.<key>`) via `useQRHandshakeShare`: it uploads
  // ciphertext to paylinkStorage, records the deletion key locally, and
  // returns the link once the upload completes. Until then we show a spinner
  // (the QR can't render without the server-assigned handle); on failure we
  // show retry copy. Scanning another user's QR from inside this sheet does
  // the same parse + handoff to the payments tab the home tab does.
  const userTag = currentWalletIdentity.tag

  const handshakeQr = useQRHandshakeShare({
    visible: qrVisible,
    name: userTag || undefined,
    l2Address: obsidionAccount?.getAddress().toString(),
  })
  const qrDisplayLabel = useMemo(
    () => (handshakeQr.payload ? qrPayloadDisplayLabel(handshakeQr.payload) : ""),
    [handshakeQr.payload],
  )

  const handleShowTagQR = useCallback(() => {
    setQrVisible(true)
  }, [])

  const handleCloseQR = useCallback(() => {
    setQrVisible(false)
  }, [])

  const handleQrShare = useCallback(async () => {
    if (!handshakeQr.payload) return
    try {
      await Share.share({ message: handshakeQr.payload })
    } catch (error) {
      logger.warn("[Profile] qr-share failed", error)
    }
  }, [handshakeQr.payload])

  // Single owner of the scan: `useQRHandshakeScan` tries the encrypted-connect
  // handshake (`/connect#…`) FIRST and only falls back to the legacy bare-tag
  // `openTag` path when the payload isn't a handshake link — so a `/connect#…`
  // scan never also fires the bare-tag add. The connect fetch + decrypt + add
  // block before navigation; only the XMTP connect-back is fire-and-forget.
  const qrHandshake = useQRHandshakeScan({
    ownTag: userTag || undefined,
    ownL2Address: obsidionAccount?.getAddress().toString(),
    onError: (message) => Alert.alert("Couldn't add contact", message),
  })

  const handleQrCopy = useCallback(async () => {
    if (!handshakeQr.payload) return
    try {
      await Clipboard.setStringAsync(handshakeQr.payload)
    } catch (error) {
      logger.warn("[Profile] qr-copy failed", error)
    }
  }, [handshakeQr.payload])

  const handleQrScanResult = useCallback(
    (payload: string) => {
      setQrVisible(false)
      void qrHandshake.scan(payload).catch((err) => {
        logger.warn("[Profile] qr-scan failed", err)
      })
    },
    [qrHandshake],
  )

  const handleReferralTap = useCallback(() => {
    Alert.alert("Coming soon", "Referral rewards aren't available yet")
  }, [])

  const handleAccountPrivacyTap = useCallback(() => {
    dispatch({ type: "NAVIGATE", to: "account" })
  }, [])

  const handleSecurityPrivacyTap = useCallback(() => {
    dispatch({ type: "NAVIGATE", to: "security" })
  }, [])

  const handleSecretKeyTap = useCallback(() => {
    Alert.alert("Coming soon", "Account backup isn't available yet")
  }, [])

  // "Log out" reuses the reset machinery: it wipes local data and reloads, but
  // preserves the passkey, so the user can sign back in with it. `resetApp`
  // shows its own confirmation prompt — relabelled here for the logout framing.
  const handleResetApp = useCallback(
    () =>
      resetApp({
        title: "Log out",
        message:
          "You'll be signed out on this device. You can sign back in anytime with your passkey.",
        confirmLabel: "Log out",
      }),
    [],
  )

  // "Full reset" is the destructive counterpart to Log out: it wipes everything
  // Log out does *plus* the passkey identity map (the user-tag map), which can
  // cost access to previously claimed @tags — hence the stronger warning.
  const handleFullReset = useCallback(
    () =>
      resetApp({
        title: "Full reset",
        message:
          "This erases all local data and your passkey identity map. You may permanently lose access to your previously claimed @tags and accounts. This can't be undone.",
        confirmLabel: "Erase everything",
        wipeIdentityMap: true,
      }),
    [],
  )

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
          Alert.alert("Coming soon", "Email verification isn't available yet")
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
    // Rename is disabled at the Registry cutover: `updateUserNameHash` exists
    // on-chain but the account-service sponsors `userSignup` only, so there is
    // no gasless rename path. Steering copy (the X-linking-row pattern) instead
    // of a dead sheet. The sheet still opens for the TAG-LESS state — there it
    // is the re-enter/verify recovery affordance, not a rename.
    if (currentWalletIdentity.tag) {
      Alert.alert(
        "Tag changes unavailable",
        "Changing your tag is temporarily unavailable. Your current tag keeps working.",
      )
      return
    }
    dispatch({ type: "OPEN_SHEET", kind: "editTag" })
  }, [currentWalletIdentity.tag])

  const handleEditEmail = useCallback(() => {
    Alert.alert("Coming soon", "Email verification isn't available yet")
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

  // Re-enter/verify recovery for the TAG-LESS state: the user types the tag
  // they remember, we forward-resolve it on the oxide Registry and confirm it
  // maps to THIS wallet's address, then restore local persistence (profile
  // store + synced Keychain identity map). Zero chain mutation — the on-chain
  // record survived whatever wiped local state; only the display string did not.
  const handleEditTagSubmit = useCallback(
    async (event: { nativeEvent: { tag: string } }) => {
      if (!profileSettings || !obsidionAccount) {
        dispatch({ type: "TAG_SUBMIT_ERROR", message: "Account not ready" })
        return
      }
      if (currentWalletIdentity.tag) {
        // The sheet only opens tag-less (handleEditTag steers renames away);
        // this is a belt-and-braces guard against a stale open sheet.
        dispatch({ type: "TAG_SUBMIT_ERROR", message: "Tag changes are temporarily unavailable" })
        return
      }
      const tag = normalizeTag(event.nativeEvent.tag)
      if (!tag) {
        dispatch({ type: "TAG_SUBMIT_ERROR", message: "Please enter a valid tag" })
        return
      }

      const l2Address = obsidionAccount.getAddress().toString()
      dispatch({ type: "TAG_SUBMIT_START" })
      submitStartedAtRef.current = Date.now()

      const fail = (message: string) => {
        submitStartedAtRef.current = null
        dispatch({ type: "TAG_SUBMIT_ERROR", message })
      }

      try {
        const resolution = await resolveTagViaRegistry(tag)
        if (resolution.status === "notFound") {
          fail("That tag isn't registered — check the spelling")
          return
        }
        if (resolution.status === "staleRollup") {
          fail("That tag is registered on an old network version")
          return
        }
        if (resolution.l2Address.toLowerCase() !== l2Address.toLowerCase()) {
          fail("That tag belongs to a different wallet")
          return
        }

        await recordCurrentWalletIdentityTag({ l2Address, tag })
        await recordPasskeyIdentityMapping({ l2Address, usertag: tag })
        submitStartedAtRef.current = null
        dispatch({ type: "TAG_SUBMIT_SUCCESS" })
        Alert.alert("Tag recovered", `Your tag is @${tag}`)
      } catch (err) {
        fail(
          err instanceof TagValidationError
            ? "Please enter a valid tag"
            : "Couldn't verify your tag — check your connection and try again",
        )
      }
    },
    [profileSettings, currentWalletIdentity, obsidionAccount],
  )

  // Foreground watchdog: if AppState returns to 'active' and a tag verify has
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
        message: "Couldn't verify your tag — please try again",
      })
    })
    return () => sub.remove()
  }, [state.editTagState.isSubmitting])

  const handleDiscoverabilityToggle = useCallback(
    async (event: { nativeEvent: { enabled: boolean } }) => {
      const newValue = event.nativeEvent.enabled
      try {
        await saveProfileSettings({ discoverable: newValue })
        Alert.alert("Saved", "Settings will sync on next app start")
      } catch (err) {
        Alert.alert(
          "Couldn't save",
          err instanceof Error ? err.message : "Please try again",
        )
      }
    },
    [saveProfileSettings],
  )

  // ─── Usage metrics (device-level, service-owned storage — not profile) ────
  const [usageMetricsEnabled, setUsageMetricsEnabled] = useState(false)
  useEffect(() => {
    let cancelled = false
    usageMetrics()
      .isEnabled()
      .then((enabled) => {
        if (!cancelled) setUsageMetricsEnabled(enabled)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [])

  const handleUsageMetricsToggle = useCallback(
    async (event: { nativeEvent: { enabled: boolean } }) => {
      const newValue = event.nativeEvent.enabled
      setUsageMetricsEnabled(newValue)
      try {
        await usageMetrics().setEnabled(newValue)
      } catch (err) {
        setUsageMetricsEnabled(!newValue)
        Alert.alert(
          "Couldn't save",
          err instanceof Error ? err.message : "Please try again",
        )
      }
    },
    [],
  )

  const handleResetMetricsId = useCallback(() => {
    Alert.alert(
      "Reset anonymous identifier",
      "This creates a new random identifier and deletes any unsent metrics, so future metrics " +
        "can't be associated with the previous identifier. Metrics that were already sent can't " +
        "be recalled.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Reset",
          style: "destructive",
          onPress: () => {
            usageMetrics()
              .resetAnonymousDeviceId()
              .then(() => Alert.alert("Done", "A new anonymous identifier was created"))
              .catch((err) =>
                Alert.alert(
                  "Couldn't reset",
                  err instanceof Error ? err.message : "Please try again",
                ),
              )
          },
        },
      ],
    )
  }, [])

  // Until settings load, we show the native view with safe defaults so the
  // tab is visually present immediately. The header renders a "Claim" CTA
  // when the wallet identity tag is absent — the same visual we'd show during
  // loading.
  const tag = currentWalletIdentity.tag
  const referral = profileSettings?.referral
  const notificationsEnabled = profileSettings?.notifications.enabled ?? false
  const appVersion = profileSettings?.appInfo.version ?? ""
  const securityHasIssues = profileSettings ? computeSecurityHasIssues(profileSettings) : false

  const { authenticationItemsJson, backupItemsJson, securityLevel } = useMemo(
    () => buildSecurityItems(profileSettings),
    [profileSettings],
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
        onBack={() => router.back()}
        onShowTagQR={handleShowTagQR}
        onReferralTap={handleReferralTap}
        onAccountPrivacyTap={handleAccountPrivacyTap}
        onSecurityPrivacyTap={handleSecurityPrivacyTap}
        onSecretKeyTap={handleSecretKeyTap}
        onNotificationsToggle={handleNotificationsToggle}
        onOpenExternalUrl={handleOpenExternalUrl}
        onShowOnboardingTap={() =>
          router.push({ pathname: "/onboarding", params: { replay: "tutorial", tag: tag ?? "" } })
        }
        onResetTap={handleResetApp}
        onFullResetTap={handleFullReset}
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
        tag={currentWalletIdentity.tag}
        emailMasked={maskedEmail(profileSettings?.identity.email)}
        zkPassportState={profileSettings?.identity.zkPassportState ?? "unverified"}
        xAccountState={profileSettings?.identity.xAccountState ?? "unlinked"}
        xHandle={profileSettings?.identity.xHandle}
        discoverable={profileSettings?.visibility.discoverable ?? false}
        usageMetricsEnabled={usageMetricsEnabled}
        onBack={handleBack}
        onEditAvatar={handleEditAvatar}
        onEditTag={handleEditTag}
        onEditEmail={handleEditEmail}
        onZkPassportTap={handleZkPassportTap}
        onLinkXAccount={handleLinkXAccount}
        onUnlinkXAccount={handleUnlinkXAccount}
        onDiscoverabilityToggle={handleDiscoverabilityToggle}
        onUsageMetricsToggle={handleUsageMetricsToggle}
        onResetMetricsIdTap={handleResetMetricsId}
      />

      <NativeEditTagSheetView
        style={[styles.layer, { zIndex: 99 }]}
        visible={state.activeSheet === "editTag"}
        pointerEvents={state.activeSheet === "editTag" ? "auto" : "none"}
        initialTag={currentWalletIdentity.tag}
        isSubmitting={state.editTagState.isSubmitting}
        errorMessage={state.editTagState.errorMessage ?? ""}
        onDismiss={handleDismissSheet}
        onSubmit={handleEditTagSubmit}
      />

      {qrVisible && handshakeQr.status === "ready" && handshakeQr.payload && (
        <NativeQRView
          style={[styles.layer, { zIndex: 99 }]}
          visible
          payload={handshakeQr.payload}
          displayLabel={qrDisplayLabel}
          onBack={handleCloseQR}
          onShare={handleQrShare}
          onCopy={handleQrCopy}
          onScanResult={(e) => handleQrScanResult(e.nativeEvent.payload)}
        />
      )}

      {/* Upload-pending / failure overlay. The native QR view needs a
          server-assigned handle to render, so until the connect upload
          completes we show a spinner here; on failure we show retry copy.
          The sheet stays dismissable mid-upload (tap Back). */}
      {qrVisible && handshakeQr.status !== "ready" && (
        <View style={[styles.layer, styles.qrPlaceholder, { zIndex: 99 }]}>
          <TouchableOpacity
            style={styles.qrPlaceholderBack}
            onPress={handleCloseQR}
            hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
          >
            <Text style={styles.qrPlaceholderBackText}>Back</Text>
          </TouchableOpacity>
          {handshakeQr.status === "error" ? (
            <>
              <Text style={styles.qrPlaceholderError}>
                {handshakeQr.error ?? "Couldn't generate code — check your connection"}
              </Text>
              <TouchableOpacity style={styles.qrRetryButton} onPress={handshakeQr.retry}>
                <Text style={styles.qrRetryText}>Try again</Text>
              </TouchableOpacity>
            </>
          ) : (
            <ActivityIndicator size="large" color="#FFFFFF" />
          )}
        </View>
      )}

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
  qrPlaceholder: {
    backgroundColor: "#070707",
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 32,
  },
  qrPlaceholderBack: {
    position: "absolute",
    top: 60,
    left: 20,
  },
  qrPlaceholderBackText: {
    color: "rgba(255,255,255,0.7)",
    fontFamily: "Inter-Regular",
    fontSize: 16,
  },
  qrPlaceholderError: {
    color: "rgba(255,255,255,0.85)",
    fontFamily: "Inter-Regular",
    fontSize: 15,
    textAlign: "center",
    marginBottom: 20,
  },
  qrRetryButton: {
    paddingHorizontal: 24,
    paddingVertical: 12,
    borderRadius: 12,
    backgroundColor: "rgba(255,255,255,0.12)",
  },
  qrRetryText: {
    color: "#FFFFFF",
    fontFamily: "Inter-Regular",
    fontSize: 16,
    fontWeight: "600",
  },
})

// ─── Helpers ────────────────────────────────────────────────────────────────


/**
 * Serialises the security-item arrays for the Swift side. We flatten
 * `UserProfileSecurity` into two ordered arrays matching the Figma layout.
 * Biometrics is the only row with a toggle in Session 1.
 */
function buildSecurityItems(profileSettings: UserProfileSettings | undefined): {
  authenticationItemsJson: string
  backupItemsJson: string
  securityLevel: "low" | "medium" | "high"
} {
  if (!profileSettings) {
    return {
      authenticationItemsJson: "[]",
      backupItemsJson: "[]",
      securityLevel: "low",
    }
  }
  const { security } = profileSettings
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
