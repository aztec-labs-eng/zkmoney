import { useState } from "react"
import { AlphaAuthService } from "@obsidion/sdk"
import { TestAlphaAuthService } from "@obsidion/front-core"
import { MobileAlphaAuthService, AsyncStorageAdapter } from "../platform"
import { TestModeAsyncStorageMasterKeyVault } from "../platform/passkey/TestModeAsyncStorageMasterKeyVault"
import { IS_TEST_ACCOUNT } from "../config"

/**
 * Returns the process-wide auth-service singleton.
 *
 * Test-mode MSK lives in plain AsyncStorage via
 * `TestModeAsyncStorageMasterKeyVault`; no biometric prompt fires in
 * test mode on simulator OR physical device. K256 signing also stays in
 * AsyncStorage. Production-mode (`IS_TEST_ACCOUNT=false`) is unchanged:
 * `MobileAlphaAuthService.get()` still constructs its own
 * `SecureKeysMasterKeyVault` internally and gates MSK reads behind Face
 * ID via the iOS Keychain. The WebAuthn-vs-K256 distinction is the only
 * other intentional test/prod difference.
 *
 * Boot-deadlock note (preserved from cancel-tx review round-2): the
 * `MobileAlphaAuthService` and `TestAlphaAuthService` singleton
 * accessors are pure constructors — they do NOT touch the keychain —
 * so both call sites (this hook + PXEInitializer) are safe to acquire
 * eagerly.
 */
export const useAuthenticator = () => {
  const [showUnlockModal] = useState<boolean>(false)
  const authService: AlphaAuthService = IS_TEST_ACCOUNT
    ? TestAlphaAuthService.get(new AsyncStorageAdapter(), new TestModeAsyncStorageMasterKeyVault())
    : MobileAlphaAuthService.get()

  return {
    showUnlockModal,
    authService,
  }
}
