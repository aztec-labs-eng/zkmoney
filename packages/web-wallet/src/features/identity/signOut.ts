import { peekAuthService } from "../../platform/auth/useAuthenticator"
import {
  bindSession,
  clearActiveStorage,
  clearCachedMsk,
  withSessionLock,
} from "../../platform/storage/activeStorage"
import { clearWalletIdentity } from "./walletIdentity"

/**
 * The destructive half of signing out, with no navigation: drop the in-memory key (which also
 * ends any restore in flight), the cached key, the entered identity, and the active-account
 * pointers, and unbind this tab's storage. The passkey and the on-chain claim survive. It all
 * happens under the session lock, in one step no commit or cleanup in any tab can interleave with,
 * and the in-memory half runs whatever the store does. Callers that need a reload (logout, the
 * chooser exit) navigate once it resolves. The onboarding wizard signs out in place and keeps the
 * pointers, because its pending registration record lives under them and must stay reachable for
 * the watcher; the cached key still goes.
 */
export function signOut(options: { keepPointers?: boolean } = {}): Promise<void> {
  const service = peekAuthService()
  return withSessionLock(async () => {
    try {
      clearWalletIdentity()
      clearCachedMsk()
      if (!options.keepPointers) clearActiveStorage()
    } finally {
      service?.clear()
      if (!options.keepPointers) bindSession(null)
    }
  })
}
