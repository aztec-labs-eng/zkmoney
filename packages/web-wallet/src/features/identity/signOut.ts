import { peekAuthService } from "../../platform/auth/useAuthenticator"
import {
  bindSession,
  clearActiveStorage,
  clearCachedMsk,
} from "../../platform/storage/activeStorage"
import { clearWalletIdentity } from "./walletIdentity"

/**
 * The destructive half of signing out, with no navigation: drop the in-memory key (which also
 * ends any restore in flight), the cached key, the entered identity, and the active-account
 * pointers, and unbind this tab's storage. The passkey and the on-chain claim survive. Callers
 * that need a reload (logout, the chooser exit) navigate afterwards. The onboarding wizard signs
 * out in place and keeps the pointers, because its pending registration record lives under them
 * and must stay reachable for the watcher; the cached key still goes.
 */
export function signOut(options: { keepPointers?: boolean } = {}): void {
  peekAuthService()?.clear()
  clearWalletIdentity()
  clearCachedMsk()
  if (!options.keepPointers) {
    clearActiveStorage()
    bindSession(null)
  }
}
