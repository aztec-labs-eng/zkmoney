/**
 * The host the page's platform carries for the wallet's flows, built over this app's session
 * holder, screens and copy, which `platform/` cannot import.
 */
import type { PlatformL1Wallet } from "@obsidion/front-core"
import type { Config } from "wagmi"
import {
  mayStartLaptopCeremony,
  PhoneUnreachableError,
  routeForChoice,
} from "@obsidion/passkey-web"
import logoutCopy from "@obsidion/wallet-features/identity/logout.copy"
import { zkMoneyLinkHostEnabled } from "../config/features"
import { errorCopy, errorMessage } from "../errors/catalog"
import { showErrorModal, showReportableError } from "../errors/errorModal"
import { noteBackupSignIn, type BackupSignInFacts } from "../features/identity/backupSignIn"
import { PasskeyMismatchError } from "../features/identity/passkeyMismatch"
import { PHONE_CREATION, signUpSheetOptions } from "../features/identity/signUpSheetOptions"
import { requestLinkOrigin } from "../features/requests/requestLinkCreation"
import { SessionChangedError } from "../platform/auth/sessionErrors"
import type { BrowserHost } from "../platform/browserPlatform"
import { clearSessionEverywhere, NO_SESSION } from "../platform/storage/activeStorage"
import { stageDeviceKeys } from "../platform/storage/deviceKeys"
import { tabStash } from "../platform/storage/tabStash"
import { leavePage } from "../platform/storage/walletStorage"
import {
  failureCode,
  fireEvent,
  fireOnboardingEvent,
  lapTimer,
  reportLanding,
} from "../lib/analytics"
import { firstInTab } from "../lib/trafficSource"
import { enteredIdentity, saveIdentity } from "../session/account"
import {
  getL1Clients,
  isWalletDisconnect,
  isWalletRejection,
  isWrongNetwork,
} from "../session/l1Wallet"
import {
  activeNamespace,
  handOffAccount,
  servesAnotherAccount,
  signedInAccount,
  stopSession,
} from "../session/session"
import { reloadIfSessionSwitched } from "../session/sessionReload"
import { stillCommitted } from "../session/stillCommitted"
import { WalletPromptOpenError } from "../session/walletPrompt"

/**
 * The browser's passkey policy, the session holder and the tab's storage, the page's exits, the
 * failures it shows and the errors the screens tell apart, its analytics and the backup sign-in's
 * report, and the origins a shared link opens on.
 */
export function browserHost(): Omit<BrowserHost, "l1Wallet"> {
  return {
    passkey: {
      unprobed: { reach: "unknown", creation: PHONE_CREATION },
      mayStartLaptopCeremony,
      phoneUnreachable: () => new PhoneUnreachableError(),
      routeForChoice,
      sheetOptions: signUpSheetOptions,
    },
    session: {
      activeNamespace,
      clearSessionEverywhere,
      stageSignedOutKeys: (w, keepPointers) =>
        stageDeviceKeys(w, keepPointers ? { msk: null } : NO_SESSION),
      stopSession,
      handOff: handOffAccount,
      signedInAccount,
      stillCommitted,
      servesAnotherAccount,
      saveIdentity,
      enteredIdentity,
      reloadIfSessionSwitched,
    },
    navigation: { leavePage: () => leavePage("/claim"), leaveTo: (path) => leavePage(path) },
    storage: { tabStash },
    errors: {
      logoutFailed: (error, retry) =>
        showReportableError(error, "identity:logout", {
          message: logoutCopy.failed,
          ...(retry ? { retry: { label: logoutCopy.retry, run: retry } } : {}),
        }),
      sessionChanged: () => new SessionChangedError(),
      passkeyMismatch: () => new PasskeyMismatchError(),
      report: showReportableError,
      notice: showErrorModal,
      message: errorMessage,
      words: errorCopy,
    },
    telemetry: {
      keyCommitted: ({
        backupFacts,
      }: {
        credentialId: string
        pubkey: string
        backupFacts?: BackupSignInFacts
      }) => {
        if (backupFacts) noteBackupSignIn("succeeded", backupFacts)
      },
      event: fireEvent,
      onboardingEvent: fireOnboardingEvent,
      landing: reportLanding,
      failureCode,
      firstInTab,
      lapTimer,
    },
    links: {
      // Read when a link is built: a suite that stubs `location` does so after the page opens.
      get origin() {
        return location.origin
      },
      linkHost: zkMoneyLinkHostEnabled,
      requestOrigin: requestLinkOrigin,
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
