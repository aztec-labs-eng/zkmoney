import { forgetRetiredSession } from "../../platform/auth/retiredSession"
import { peekAuthService } from "../../platform/auth/useAuthenticator"
import {
  NO_SESSION,
  clearSessionEverywhere,
  withSessionLock,
} from "../../platform/storage/activeStorage"
import { pageDatabase, stageDeviceKeys } from "../../platform/storage/deviceKeys"
import { DEPOSIT_ENTRY_CHANGED, stageIdentityCleared } from "../../session/account"

export type SignOutOptions = {
  keepPointers?: boolean
  /** Leave other rollups' sessions alone: for a sign-out the user did not ask for. */
  localOnly?: boolean
}

/**
 * The destructive half of signing out, with no navigation. The in-memory key and the retired
 * session go at once, with a fence that keeps any cache from restoring the key until the next
 * commit. Then, under the session lock a sign-in's commit also takes, the session tuple leaves every
 * other rollup's database and any copy an older build left in `localStorage`, and this rollup's
 * identity, cached key and pointers go as one transaction. It resolves once everything is saved, so
 * callers that navigate await it. The passkey and the on-chain claim survive. The onboarding wizard
 * keeps the pointers, because its pending registration record lives under them.
 */
export async function signOut(options: SignOutOptions = {}): Promise<void> {
  peekAuthService()?.lockOut()
  forgetRetiredSession()
  await withSessionLock(async () => {
    if (!options.localOnly) await clearSessionEverywhere()
    await pageDatabase().write(async (w) => {
      stageIdentityCleared(w)
      stageDeviceKeys(w, options.keepPointers ? { msk: null } : NO_SESSION)
    })
  })
  window.dispatchEvent(new Event(DEPOSIT_ENTRY_CHANGED))
}
