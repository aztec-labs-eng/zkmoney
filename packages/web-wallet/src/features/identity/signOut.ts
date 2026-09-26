import { peekAuthService } from "../../platform/auth/useAuthenticator"
import {
  clearActiveStorage,
  clearCachedMsk,
  clearSessionEverywhere,
  getActiveStorageId,
  withSessionLock,
} from "../../platform/storage/activeStorage"
import { clearWalletIdentity } from "./walletIdentity"

export type SignOutOptions = {
  keepPointers?: boolean
  /** Leave other rollups' sessions alone: for a sign-out the user did not ask for. */
  localOnly?: boolean
}

/**
 * The destructive half of signing out, with no navigation. The in-memory key goes at once, with a
 * fence that keeps any cache from restoring it until the next commit; then the cached key, the
 * entered identity and the active-account pointers go, synchronously, so a caller that navigates
 * without awaiting still leaves nothing behind. Then, under the session lock a sign-in's commit
 * also takes, the active session goes again (for a commit that landed in between) together with
 * the session tuple in every other rollup's partition, so a logout leaves no cached key anywhere on
 * the origin. The passkey and the on-chain claim survive. Callers that need a reload (logout, the
 * chooser exit) navigate once it resolves. The onboarding wizard signs out in place and keeps the
 * pointers, because its pending registration record lives under them and must stay reachable for
 * the watcher; the cached key still goes.
 */
export async function signOut(options: SignOutOptions = {}): Promise<void> {
  peekAuthService()?.lockOut()
  // A store that refuses a removal throws; the async wrapper turns that into a rejected promise, so
  // callers that reload only on success (logout, the chooser exit) do not reload on a refusal.
  signOutNow(options)
  await withSessionLock(async () => {
    clearCachedMsk()
    if (!options.keepPointers && getActiveStorageId() !== null) clearActiveStorage()
    if (!options.localOnly) clearSessionEverywhere()
  })
}

/** The active partition's half alone, synchronous. */
export function signOutNow(options: SignOutOptions = {}): void {
  clearWalletIdentity()
  clearCachedMsk()
  if (!options.keepPointers) {
    clearActiveStorage()
  }
}
