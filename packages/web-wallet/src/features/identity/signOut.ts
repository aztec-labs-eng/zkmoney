import { peekAuthService } from "../../platform/auth/useAuthenticator"
import type { WebAlphaAuthService } from "../../platform/auth/WebAlphaAuthService"
import {
  bindSession,
  clearActiveStorage,
  clearCachedMsk,
  withSessionLock,
} from "../../platform/storage/activeStorage"
import { clearWalletIdentity } from "./walletIdentity"

export type SignOutOptions = { keepPointers?: boolean }

/**
 * The destructive half of signing out, with no navigation. The in-memory key goes at once, with a
 * fence that keeps any cache from restoring it until the next commit; then, under the session lock
 * no commit or cleanup in any tab can interleave with, the cached key, the entered identity and the
 * active-account pointers go and this tab is unbound. The passkey and the on-chain claim survive.
 * Callers that need a reload (logout, the chooser exit) navigate once it resolves. The onboarding
 * wizard signs out in place and keeps the pointers, because its pending registration record lives
 * under them and must stay reachable for the watcher; the cached key still goes.
 */
export function signOut(options: SignOutOptions = {}): Promise<void> {
  const service = peekAuthService()
  service?.lockOut()
  return withSessionLock(async () => signOutNow(options))
}

/**
 * The store half alone. Only for a caller already holding the session lock (the browser-wide
 * forget), after it has fenced the service itself; everyone else calls `signOut`.
 */
export function signOutNow(options: SignOutOptions = {}, service?: WebAlphaAuthService): void {
  try {
    clearWalletIdentity()
    clearCachedMsk()
    if (!options.keepPointers) clearActiveStorage()
  } finally {
    service?.lockOut()
    if (!options.keepPointers) bindSession(null)
  }
}
