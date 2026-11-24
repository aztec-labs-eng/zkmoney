/**
 * The host the page's platform carries for the wallet's flows, built over this app's session
 * holder, screens and copy, which `platform/` cannot import.
 */
import {
  mayStartLaptopCeremony,
  PhoneUnreachableError,
  routeForChoice,
} from "@obsidion/passkey-web"
import logoutCopy from "@obsidion/wallet-features/identity/logout.copy"
import { zkMoneyLinkHostEnabled } from "../config/features"
import { showReportableError } from "../errors/errorModal"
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
import { activeNamespace, stopSession } from "../session/session"

/**
 * The browser's passkey policy, the session holder and the tab's storage, the logout's exit and
 * report, the errors the screens tell apart, the backup sign-in's report, and the origins a shared
 * link opens on.
 */
export function browserHost(): BrowserHost {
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
    },
    navigation: { leavePage: () => leavePage("/claim") },
    storage: { tabStash },
    errors: {
      logoutFailed: (error, retry) =>
        showReportableError(error, "identity:logout", {
          message: logoutCopy.failed,
          ...(retry ? { retry: { label: logoutCopy.retry, run: retry } } : {}),
        }),
      sessionChanged: () => new SessionChangedError(),
      passkeyMismatch: () => new PasskeyMismatchError(),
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
