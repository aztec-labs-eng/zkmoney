import React, { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react"
import { Alert, AppState, AppStateStatus, Linking, Share, StyleSheet, View } from "react-native"
import { useRouter } from "expo-router"
import { Buffer } from "buffer"
import { useAccountContext, TagService, normalizeTag } from "@obsidion/front-core"

import { signTagUpdate, computeUpdateMessage } from "../../src/utils/tagAuth"
import { TagAttestService } from "../../src/platform/TagAttestService"
import { classifyTagError } from "../../src/profile/classifyTagError"
import { ENS_GATEWAY_URL } from "../../src/config"

import {
  NativeProfileTabView,
  NativeSecurityPrivacyView,
  NativeAccountPrivacyView,
  NativeEditTagSheetView,
  NativeQRView,
} from "../../modules/native-ui"
import {
  buildUserQRPayload,
  parseUserTagFromQRPayload,
  qrPayloadDisplayLabel,
} from "../../src/utils/qrPayload"
import type {
  ProfileOpenExternalUrlKind,
  SecurityItemKey,
} from "../../modules/native-ui"
import {
  useUserProfile,
  computeSecurityHasIssues,
} from "../../src/profile/useUserProfile"
import { recordCurrentWalletIdentityTag } from "../../src/profile/currentWalletIdentity"
import { INITIAL_PROFILE_STATE, profileReducer } from "../../src/profile/profileReducer"
import { sanitizeRecoveryStatus } from "../../src/profile/sanitizeRecoveryStatus"
import { maskedEmail } from "../../src/profile/maskedEmail"
import { PROFILE_EXTERNAL_URLS } from "../../src/config"
import { useBottomSheet } from "../../src/contexts/BottomSheetContext"
import type { UserProfileSettings } from "../../src/profile/types"
import {
  getXmtpArchiveService,
  logRestoreSnapshot,
} from "../../src/backend/xmtp/xmtpArchiveServiceWiring"
import { restoreInspectionEnabled } from "../../src/backend/xmtp/inspectRestoredArchive"
import {
  describeBackupOutcome,
  describeRestoreOutcome,
  describeICloudError,
  describeRestorePreview,
} from "../../src/backend/xmtp/backupRestoreMessages"

// ─── Route ──────────────────────────────────────────────────────────────────
// `UserProfileProvider` is mounted at `(tabs)/_layout.tsx` so every tab
// (Payments, SendFundsLinkNative, etc.) can read profile state without each
// route having to re-wrap.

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
  const { recoverSigningKey, obsidionAccount, getSecretKey } = useAccountContext()
  const router = useRouter()

  // XMTP iCloud archive backup/restore (Units 4–7). Built from the auth service
  // (derives the archive key) + the live XMTP client manager. `archiveBusy`
  // guards against concurrent taps (the service is also single-flight).
  const archiveService = useMemo(() => getXmtpArchiveService(), [])
  const [archiveBusy, setArchiveBusy] = useState(false)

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
  // The QR encodes a full `https://<tag>.zk.money` URL (see
  // `src/utils/qrPayload.ts`). Scanning another user's QR from inside this
  // sheet performs the same parse + handoff to the payments tab that the
  // home tab does — so the user lands in the new contact's chat regardless
  // of where they opened the scanner.
  const userTag = currentWalletIdentity.tag
  const qrPayload = useMemo(() => buildUserQRPayload(userTag || ""), [userTag])
  const qrDisplayLabel = useMemo(() => qrPayloadDisplayLabel(qrPayload), [qrPayload])
  const qrUserHandle = useMemo(
    () => (userTag ? `@${userTag}.zk.money` : "@"),
    [userTag],
  )
  const qrUserName = useMemo(() => (userTag || "you"), [userTag])

  const handleShowTagQR = useCallback(() => {
    setQrVisible(true)
  }, [])

  const handleCloseQR = useCallback(() => {
    setQrVisible(false)
  }, [])

  const handleQrShare = useCallback(async () => {
    try {
      await Share.share({ message: qrPayload })
    } catch (error) {
      console.warn("[Profile] qr-share failed", error)
    }
  }, [qrPayload])

  const handleQrScanResult = useCallback(
    (payload: string) => {
      setQrVisible(false)
      const scannedTag = parseUserTagFromQRPayload(payload)
      if (!scannedTag) {
        console.warn("[Profile] qr-scan: unrecognised payload", payload)
        return
      }
      if (userTag && scannedTag === userTag.toLowerCase()) return
      router.push({ pathname: "/(tabs)/payments", params: { openTag: scannedTag } })
    },
    [router, userTag],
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

  const handleBackup = useCallback(async () => {
    if (archiveBusy) return
    setArchiveBusy(true)
    try {
      const outcome = await archiveService.backup()
      const { title, body } = describeBackupOutcome(outcome)
      Alert.alert(title, body)
    } catch (err) {
      // Log the raw error (code + localizedDescription) before it's reduced to
      // canned copy — the alert only shows a category, the logs show the cause.
      console.warn("[Profile] XMTP backup failed", err)
      const { title, body } = describeICloudError(err)
      Alert.alert(title, body)
    } finally {
      setArchiveBusy(false)
    }
  }, [archiveBusy, archiveService])

  const handleRestore = useCallback(async () => {
    if (archiveBusy) return
    setArchiveBusy(true)
    try {
      const outcome = await archiveService.restore(
        (preview) =>
          new Promise<boolean>((resolve) => {
            Alert.alert("Restore from iCloud", describeRestorePreview(preview), [
              { text: "Cancel", style: "cancel", onPress: () => resolve(false) },
              { text: "Restore", onPress: () => resolve(true) },
            ])
          }),
      )
      // Dev/test only: log a Markdown snapshot of what was just imported so we
      // can inspect the restored conversational layer and scope future handling.
      if (outcome.status === "restored" && restoreInspectionEnabled()) {
        try {
          await logRestoreSnapshot()
        } catch (snapErr) {
          console.warn("[Profile] restore snapshot failed", snapErr)
        }
      }
      if (outcome.status !== "cancelled") {
        const { title, body } = describeRestoreOutcome(outcome)
        Alert.alert(title, body)
      }
    } catch (err) {
      console.warn("[Profile] XMTP restore failed", err)
      const { title, body } = describeICloudError(err)
      Alert.alert(title, body)
    } finally {
      setArchiveBusy(false)
    }
  }, [archiveBusy, archiveService])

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
        case "xmtp-backup":
          void handleBackup()
          return
        case "xmtp-restore":
          void handleRestore()
          return
        case "biometrics":
          // Biometrics is driven by its toggle; tapping the row is a no-op.
          return
      }
    },
    [handleRecoverSigningKey, handleBackup, handleRestore, state.recoveringSigningKey],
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

  const handleEditTagSubmit = useCallback(
    async (event: { nativeEvent: { tag: string } }) => {
      if (!profileSettings || !obsidionAccount) {
        dispatch({ type: "TAG_SUBMIT_ERROR", message: "Account not ready" })
        return
      }
      const oldTag = currentWalletIdentity.tag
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

        await recordCurrentWalletIdentityTag({ l2Address, tag: newTag })
        submitStartedAtRef.current = null
        dispatch({ type: "TAG_SUBMIT_SUCCESS" })
        Alert.alert("Tag updated", `Your tag is now @${newTag}`)
      } catch (err) {
        submitStartedAtRef.current = null
        dispatch({ type: "TAG_SUBMIT_ERROR", message: classifyTagError(err) })
      }
    },
    [profileSettings, currentWalletIdentity, obsidionAccount, getSecretKey],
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
        tag={currentWalletIdentity.tag}
        emailMasked={maskedEmail(profileSettings?.identity.email)}
        zkPassportState={profileSettings?.identity.zkPassportState ?? "unverified"}
        xAccountState={profileSettings?.identity.xAccountState ?? "unlinked"}
        xHandle={profileSettings?.identity.xHandle}
        discoverable={profileSettings?.visibility.discoverable ?? false}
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
        initialTag={currentWalletIdentity.tag}
        isSubmitting={state.editTagState.isSubmitting}
        errorMessage={state.editTagState.errorMessage ?? ""}
        onDismiss={handleDismissSheet}
        onSubmit={handleEditTagSubmit}
      />

      {qrVisible && (
        <NativeQRView
          style={[styles.layer, { zIndex: 99 }]}
          visible
          userName={qrUserName}
          userHandle={qrUserHandle}
          payload={qrPayload}
          displayLabel={qrDisplayLabel}
          onBack={handleCloseQR}
          onHelp={() => Alert.alert("Coming soon", "QR help isn't available yet")}
          onShare={handleQrShare}
          onScan={() => {}}
          onScanResult={(e) => handleQrScanResult(e.nativeEvent.payload)}
        />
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
    // XMTP conversation backup/restore (Unit 7). Static rows — driven by the
    // archive service, not by `profileSettings.security`.
    { key: "xmtp-backup", needsAttention: false },
    { key: "xmtp-restore", needsAttention: false },
  ]
  return {
    authenticationItemsJson: JSON.stringify(auth),
    backupItemsJson: JSON.stringify(backup),
    securityLevel: security.level,
  }
}
