import type { UseAuthenticator } from "@obsidion/front-core"
import { loadConfig } from "../../config/env"
import { WebStorageAdapter } from "../storage/WebStorageAdapter"
import { WebAlphaAuthService } from "./WebAlphaAuthService"

let singleton: WebAlphaAuthService | undefined

/** Process-wide auth-service singleton (mirrors mobile's `MobileAlphaAuthService.get()`). */
export function getAuthService(): WebAlphaAuthService {
  if (!singleton) {
    const config = loadConfig()
    singleton = new WebAlphaAuthService({
      storage: new WebStorageAdapter(),
      rpId: config.rpId,
      rpName: config.rpName,
    })
  }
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
