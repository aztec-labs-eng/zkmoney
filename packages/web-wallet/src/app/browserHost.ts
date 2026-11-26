/**
 * The host the page's platform carries for the wallet's flows, built over this app's session
 * holder, screens and copy, which `platform/` cannot import.
 */
import type { Pace } from "@obsidion/core/cadence"
import type { L1Exits, PlatformL1Wallet } from "@obsidion/front-core"
import { currentDevicePosture } from "../platform/auth/passkey/browser/devicePosture"
import { inAppBrowserRefusal } from "../platform/auth/passkey/browser/inAppBrowser"
import {
  currentMacCopyMayBeWrong,
  mayStartLaptopCeremony,
} from "../platform/auth/passkey/browser/passkeyCapabilities"
import { currentUserAgentInfoSync } from "../platform/auth/passkey/browser/userAgentInfo"
import { bytesToBase64Url, base64UrlToBytes } from "../platform/auth/passkey/ceremony/bytes"
import {
  passkeysSupported,
  isBlockedPromptError,
  isNoCredentialError,
  passkeyExtensionFor,
} from "../platform/auth/passkey/ceremony/passkeyCeremony"
import { renamePasskey } from "../platform/auth/passkey/drivers"
import { routeForChoice } from "../platform/auth/passkey/options/signUpOptions"
import {
  AmbiguousPasskeyError,
  isPasskeyCancelled,
  isPasskeyPolicyError,
  LaptopPasskeyRefusedError,
  NoPrfError,
  NoWalletForPasskeyError,
  passkeyWritten,
  PhoneUnreachableError,
} from "../platform/auth/passkey/refusals/passkeyErrors"
import { providerNameFor } from "../platform/auth/passkey/rules/passkeyProviders"
import { isPhysicalOnly, signInKeyChoices } from "../platform/auth/passkey/rules/slotRule"
import { requestLinkOrigin } from "@obsidion/wallet-features/flows/requests/requestLinkCreation"
import logoutCopy from "@obsidion/wallet-features/identity/logout.copy"
import type { Config } from "wagmi"
import type { WebWalletConfig } from "../config/env"
import { registrationAsks } from "./askRules"
import {
  backupPasskeySettingsEnabled,
  e2ePaylinkGraceSeconds,
  emailLockedLinksEnabled,
  zkMoneyLinkHostEnabled,
} from "../config/features"
import { errorCopy, errorMessage } from "../errors/catalog"
import { reportEnv, showErrorModal, showReportableError } from "../errors/errorModal"
import { sendErrorReport } from "../errors/shareErrorReport"
import { noteBackupSignIn, type BackupSignInFacts } from "../telemetry/backupSignIn"
import { PasskeyMismatchError } from "../platform/auth/passkeyMismatch"
import { PHONE_CREATION, signUpSheetOptions } from "../platform/auth/signUpSheetOptions"
import { desktopBridgeChannel, injectedWalletChannel } from "../session/l1ExitChannels"
import { backupRefusal, securityKeyWithoutPrf } from "../platform/auth/backupCreation"
import { SessionChangedError } from "../platform/auth/sessionErrors"
import {
  DesktopBridgeUpdateRequiredError,
  DesktopRecheckTimeoutError,
  DesktopSendOpenError,
  DesktopSendUnresolvedError,
  isDesktopL1SubmitActive,
  submitViaDesktopBridge,
} from "../platform/desktopBridge"
import type { BrowserHost } from "../platform/browserPlatform"
import { clearSessionEverywhere, NO_SESSION } from "../platform/storage/activeStorage"
import { stageDeviceKeys } from "../platform/storage/deviceKeys"
import { platformStorage } from "../platform/storage/platformStorage"
import {
  getRequestBroadcaster,
  getXmtpUiState,
  xmtpUnavailableCode,
} from "../platform/xmtp/xmtpLifecycle"
import { leavePage } from "../platform/storage/walletStorage"
import { failureCode, lapTimer, type Analytics } from "../lib/analytics"
import type { DemoMode } from "../dev/demoFlag"
import { backupPasskeyOutcomeFor } from "../lib/backupPasskeyTelemetry"
import { enteredIdentity, saveIdentity } from "../session/account"
import {
  getL1Clients,
  isWalletDisconnect,
  isWalletRejection,
  isWrongNetwork,
} from "../session/l1Wallet"
import { servesAnotherAccount, stopSession, type CurrentSession } from "../session/currentSession"
import { activeNamespace, handOffAccount, signedInAccount } from "../session/session"
import { reloadIfSessionSwitched } from "../session/sessionReload"
import { stillCommitted } from "../session/stillCommitted"
import { WalletPromptOpenError } from "@obsidion/front-core"

/**
 * The browser's passkey policy, the session holder and the tab's storage, the page's exits, the
 * failures it shows and the errors the screens tell apart, the page's `analytics` and the backup
 * sign-in's report, and the origins a shared link opens on. Each member reads its module's export,
 * or the member of `analytics`, when it is called, so a suite that mocks or spies on either after
 * the page opens is the one it calls.
 */
export function browserHost(
  current: CurrentSession,
  analytics: Analytics,
  demo: Pick<DemoMode, "active">,
): Omit<BrowserHost, "l1Wallet" | "l1" | "provers"> {
  return {
    registrationAsks,
    passkey: {
      unprobed: { reach: "unknown", creation: PHONE_CREATION },
      mayStartLaptopCeremony,
      phoneUnreachable: () => new PhoneUnreachableError(),
      routeForChoice,
      // Only the ticket sheet's pick is re-checked, and a pick never is the phone's link, whose
      // Continue starts nothing: a phone the gate finds out of reach must not pass as one.
      sheetOptions: (input) =>
        signUpSheetOptions({
          ...input,
          backupAddable: backupPasskeySettingsEnabled,
          phoneLink: false,
        }),
      isCancelled: (error) => isPasskeyCancelled(error),
      isRefusal: (error): error is Error => isPasskeyPolicyError(error),
      passkeyTelemetry: { begin: (context) => analytics.passkeys.tracker.begin(context) },
      backupPasskeyOutcomeFor: (error) => backupPasskeyOutcomeFor(error),
      written: (error) => passkeyWritten(error),
      backupRefusal: (error) => backupRefusal(error),
      securityKeyWithoutPrf: (error) => securityKeyWithoutPrf(error),
      base64Url: (bytes) => bytesToBase64Url(bytes),
      rename: (rpId, userHandle, name) => renamePasskey(rpId, base64UrlToBytes(userHandle), name),
      providerName: (aaguid) => providerNameFor(aaguid),
      isPhysicalOnly: (transports) => isPhysicalOnly(transports),
      onLaptop: () => currentDevicePosture() === "laptop",
      onWindows: () => currentUserAgentInfoSync().osFamily === "windows",
      extension: () => passkeyExtensionFor(),
      macCopyMayBeWrong: (answer) => currentMacCopyMayBeWrong(answer),
      inAppRefusal: (error) => inAppBrowserRefusal(error),
      blockedPrompt: (error) => isBlockedPromptError(error),
      noPrfManager: (error) => (error instanceof NoPrfError ? error.manager : undefined),
      appleRefusedHere: (error) =>
        error instanceof LaptopPasskeyRefusedError && error.appleRefusedHere,
      keyChoices: (keys) => signInKeyChoices(keys),
      ambiguousPasskey: () => new AmbiguousPasskeyError(),
      noWalletForPasskey: () => new NoWalletForPasskeyError(),
      noCredential: (error) => isNoCredentialError(error),
      onPhone: () => currentDevicePosture() === "phone",
      supported: () => passkeysSupported(),
    },
    session: {
      activeNamespace,
      clearSessionEverywhere,
      stageSignedOutKeys: (w, keepPointers) =>
        stageDeviceKeys(w, keepPointers ? { msk: null } : NO_SESSION),
      stopSession: () => stopSession(current),
      handOff: (session, account) => handOffAccount(session, account),
      signedInAccount: (session) => signedInAccount(session),
      stillCommitted: (session) => stillCommitted(session),
      servesAnotherAccount: (device: Parameters<typeof servesAnotherAccount>[1]) =>
        servesAnotherAccount(current, device),
      saveIdentity: (page, identity, stillOwns) => saveIdentity(page, identity, stillOwns),
      enteredIdentity: (identity, passkeyMap, rpId) => enteredIdentity(identity, passkeyMap, rpId),
      reloadIfSessionSwitched: (session, l2Address) => reloadIfSessionSwitched(session, l2Address),
    },
    navigation: { leavePage: () => leavePage("/claim"), leaveTo: (path) => leavePage(path) },
    storage: platformStorage,
    errors: {
      logoutFailed: (error, retry) =>
        showReportableError(error, "identity:logout", {
          message: logoutCopy.failed,
          ...(retry ? { retry: { label: logoutCopy.retry, run: retry } } : {}),
        }),
      sessionChanged: () => new SessionChangedError(),
      passkeyMismatch: () => new PasskeyMismatchError(),
      report: (error, context, options) => showReportableError(error, context, options),
      notice: (notice) => showErrorModal(notice),
      send: (report) =>
        sendErrorReport({ ...report, env: reportEnv(analytics.passkeys.tracker) }, analytics, demo),
      message: (error) => errorMessage(error),
      words: (error) => errorCopy(error),
    },
    telemetry: {
      keyCommitted: ({
        backupFacts,
      }: {
        credentialId: string
        pubkey: string
        backupFacts?: BackupSignInFacts
      }) => {
        if (backupFacts) noteBackupSignIn(analytics, "succeeded", backupFacts)
      },
      event: (...args: Parameters<Analytics["fireEvent"]>) => analytics.fireEvent(...args),
      onboardingEvent: (...args: Parameters<Analytics["fireOnboardingEvent"]>) =>
        analytics.fireOnboardingEvent(...args),
      analyticsEnabled: () => analytics.enabled(),
      paylinkEvent: (event) => analytics.firePaylinkEvent(event),
      landing: (...args: Parameters<Analytics["reportLanding"]>) =>
        analytics.reportLanding(...args),
      failureCode: (error) => failureCode(error),
      firstInTab: (name) => analytics.firstInTab(name),
      firstInPage: (key) => analytics.firstInPage(key),
      lapTimer: () => lapTimer(),
      signingFlow: (flow) => analytics.passkeys.holdSigningFlow(flow),
      backupSignIn: (outcome, facts) => noteBackupSignIn(analytics, outcome, facts),
    },
    messaging: {
      broadcaster: () => getRequestBroadcaster(),
      unavailableCode: () => xmtpUnavailableCode(getXmtpUiState()),
    },
    links: {
      // Read when a link is built: a suite that stubs `location` does so after the page opens.
      get origin() {
        return location.origin
      },
      linkHost: zkMoneyLinkHostEnabled,
      emailLocked: emailLockedLinksEnabled,
      ...(e2ePaylinkGraceSeconds ? { claimGraceSeconds: BigInt(e2ePaylinkGraceSeconds) } : {}),
      requestOrigin: (network) => requestLinkOrigin(location.origin, network),
    },
  }
}

/** The L1 wallet calls over the page's wagmi config, and how their failures read. */
export function browserL1Wallet(wagmi: Config): PlatformL1Wallet {
  return {
    clients: (chainId, from) => getL1Clients(wagmi, chainId, from),
    isDisconnect: isWalletDisconnect,
    isRejection: isWalletRejection,
    isWrongNetwork,
    isPromptOpen: (error) => error instanceof WalletPromptOpenError,
  }
}

/**
 * The page's L1 exits: the wallet connected over `wagmi` signs, except in the desktop launcher,
 * whose Chrome profile has no wallet extension, where a helper page in the user's browser does.
 */
export function browserL1Exits(
  config: WebWalletConfig,
  wagmi: Config,
  pace: Pick<Pace, "foreignMs">,
): L1Exits {
  return {
    viaHelperPage: () => isDesktopL1SubmitActive(),
    walletChannel: (opts) => injectedWalletChannel(config, { ...opts, wagmi, pace }),
    helperPageChannel: (params) => desktopBridgeChannel({ ...params, pace }),
    helperPageTransfer: (transfer) => submitViaDesktopBridge(transfer),
    isTransferUnresolved: (error) => error instanceof DesktopSendUnresolvedError,
    isTransferRefused: (error): error is Error =>
      error instanceof DesktopRecheckTimeoutError ||
      error instanceof DesktopBridgeUpdateRequiredError ||
      error instanceof DesktopSendOpenError,
  }
}
