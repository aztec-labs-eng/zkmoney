import { peekAuthService } from "../../platform/auth/useAuthenticator"
import { clearActiveStorage } from "../../platform/storage/activeStorage"
import { clearWalletIdentity } from "./walletIdentity"

/**
 * The destructive half of signing out, with no navigation: drop the in-memory key, the entered
 * identity, and the active-account pointers. The passkey and the on-chain claim survive. Callers
 * that need a reload (logout, the chooser exit) navigate afterwards. The onboarding wizard signs
 * out in place and keeps the pointers, because its pending registration record lives under them
 * and must stay reachable for the watcher.
 */
export function signOut(options: { keepPointers?: boolean } = {}): void {
  peekAuthService()?.clear()
  clearWalletIdentity()
  if (!options.keepPointers) clearActiveStorage()
}
