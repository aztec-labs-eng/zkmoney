import { useState } from "react"
import { AlphaAuthService } from "@obsidion/sdk"
import { TestAlphaAuthService } from "@obsidion/front-core"
import { MobileAlphaAuthService, AsyncStorageAdapter, SecureKeysMasterKeyVault } from "../platform"
import { IS_TEST_ACCOUNT } from "../config"

/**
 * Returns the process-wide auth-service singleton.
 *
 * After U7 unification: test-mode MSK lives in iOS Keychain via
 * `SecureKeysMasterKeyVault`, matching production. The K256 signing
 * key still lives in AsyncStorage (the WebAuthn-vs-K256 distinction
 * is the only intentional test/prod difference). Test mode runs on
 * both simulator and physical devices; on device the first MSK read
 * surfaces a biometric prompt (Maestro flows on simulator skip the
 * biometric flags entirely via `#if targetEnvironment(simulator)`).
 *
 * Boot-deadlock note (preserved from cancel-tx review round-2):
 * `MobileAlphaAuthService.get()` and `TestAlphaAuthService.get(...)` are
 * pure constructors — they do NOT touch the keychain — so both call
 * sites (this hook + PXEInitializer) are safe to acquire eagerly.
 */
export const useAuthenticator = () => {
  const [showUnlockModal] = useState<boolean>(false)
  const authService: AlphaAuthService = IS_TEST_ACCOUNT
    ? TestAlphaAuthService.get(new AsyncStorageAdapter(), new SecureKeysMasterKeyVault())
    : MobileAlphaAuthService.get()

  return {
    showUnlockModal,
    authService,
  }
}
