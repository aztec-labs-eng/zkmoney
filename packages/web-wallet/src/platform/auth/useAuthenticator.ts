import type { UseAuthenticator } from "@obsidion/front-core"
import { getConfig } from "../../config/env"
import { webStorage } from "../storage/WebStorageAdapter"
import { WebAlphaAuthService } from "./WebAlphaAuthService"

let singleton: WebAlphaAuthService | undefined

/** Process-wide auth-service singleton (mirrors mobile's `MobileAlphaAuthService.get()`). */
export function getAuthService(): WebAlphaAuthService {
  if (!singleton) {
    const config = getConfig()
    singleton = new WebAlphaAuthService({
      storage: webStorage,
      rpId: config.rpId,
      rpName: config.rpName,
      // The e2e build drives Chromium's virtual authenticators, which the hybrid hint can steer
      // the sheet away from; nothing else sets this.
      laptopHints: import.meta.env.VITE_E2E_SUPPRESS_PASSKEY_HINTS === "true" ? null : undefined,
    })
  }
  return singleton
}

/** The singleton if one was built; a sign-out before any boot has nothing to clear. */
export function peekAuthService(): WebAlphaAuthService | undefined {
  return singleton
}

/**
 * `UseAuthenticator` for front-core's `AccountProvider`/`useAccount`. Web has
 * no biometric unlock modal — a locked MSK surfaces through `useAccount`'s
 * `unlockError`/`retryUnlock` flow instead (recover → verify → commit).
 */
export const useAuthenticator: UseAuthenticator = () => ({
  showUnlockModal: false,
  authService: getAuthService(),
})
