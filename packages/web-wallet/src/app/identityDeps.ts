/** The identity domain's input on this page, which `openPage` builds once and hangs on the page. */
import {
  authKeyPubkeyHex,
  collectingDeriver,
  MAX_PASSKEY_CANDIDATES,
  memoryStore,
  resolveOxideIdentity,
  stageIdentity,
} from "@obsidion/front-core"
import {
  mayStartLaptopCeremony,
  PhoneUnreachableError,
  routeForChoice,
  type LaptopCreation,
  type PasskeyRequestScope,
  type PhoneReach,
  type SheetReopen,
  type SignUpChoice,
} from "@obsidion/passkey-web"
import { normalizePubkeyHex } from "@obsidion/sdk"
import { showReportableError } from "../errors/errorModal"
import { noteBackupSignIn, type BackupSignInFacts } from "../features/identity/backupSignIn"
import type { IdentityDeps } from "@obsidion/wallet-features/identity/identityDeps"
import logoutCopy from "@obsidion/wallet-features/identity/logout.copy"
import type { AdoptedKey } from "@obsidion/wallet-features/identity/passkeyAccount"
import { PasskeyMismatchError } from "../features/identity/passkeyMismatch"
import { PHONE_CREATION, signUpSheetOptions } from "../features/identity/signUpSheetOptions"
import { SessionChangedError } from "../platform/auth/sessionErrors"
import type {
  AccountPasskeys,
  BeginRecoveryResult,
  WebRecoverResult,
} from "../platform/auth/WebAlphaAuthService"
import { clearSessionEverywhere, NO_SESSION } from "../platform/storage/activeStorage"
import { stageDeviceKeys } from "../platform/storage/deviceKeys"
import { tabStash } from "../platform/storage/tabStash"
import { leavePage } from "../platform/storage/walletStorage"
import { pubkeyHexFrom } from "../session/account"
import { activeNamespace, stopSession } from "../session/session"

/**
 * What the identity domain runs of front-core and the SDK, which Hermes cannot load, and of this
 * front: the session holder, the browser's storage and passkey policy, and its errors and telemetry.
 */
export function pageIdentityDeps(): IdentityDeps {
  return {
    memoryStore,
    collectingDeriver,
    stageIdentity,
    resolveOxideIdentity,
    authKeyPubkeyHex,
    maxPasskeyCandidates: MAX_PASSKEY_CANDIDATES,
    normalizePubkeyHex,
    unprobed: { reach: "unknown", creation: PHONE_CREATION },
    mayStartLaptopCeremony,
    phoneUnreachable: () => new PhoneUnreachableError(),
    routeForChoice,
    sheetOptions: signUpSheetOptions,
    activeNamespace,
    clearSessionEverywhere,
    stageSignedOutKeys: (w, keepPointers) =>
      stageDeviceKeys(w, keepPointers ? { msk: null } : NO_SESSION),
    stopSession,
    leavePage: () => leavePage("/claim"),
    logoutFailed: (error, retry) =>
      showReportableError(error, "identity:logout", {
        message: logoutCopy.failed,
        ...(retry ? { retry: { label: logoutCopy.retry, run: retry } } : {}),
      }),
    sessionChanged: () => new SessionChangedError(),
    passkeyMismatch: () => new PasskeyMismatchError(),
    keyCommitted: ({ backupFacts }: AdoptedKey & { backupFacts?: BackupSignInFacts }) => {
      if (backupFacts) noteBackupSignIn("succeeded", backupFacts)
    },
    pubkeyHexFrom,
    tabStash,
  }
}

declare module "@obsidion/wallet-features/identity/ceremonyGate" {
  interface PasskeyTerms {
    reach: PhoneReach
    creation: LaptopCreation
    choice: SignUpChoice
    reopen: SheetReopen
    recovered: WebRecoverResult
    begun: BeginRecoveryResult
    accountPasskeys: AccountPasskeys
    requestScope: PasskeyRequestScope
  }
}
