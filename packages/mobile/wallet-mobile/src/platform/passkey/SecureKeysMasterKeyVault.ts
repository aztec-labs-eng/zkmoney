/**
 * SecureKeysMasterKeyVault — concrete `MasterKeyVault` for mobile.
 *
 * Wraps `SecureKeys.*MasterSecret` so test-mode MSK reads/writes go
 * through the same iOS Keychain path production uses. The wrapper is
 * stateless and safe to construct at multiple sites — `SecureKeys`
 * itself is the singleton.
 *
 * Simulator-only: the R9 runtime guard (in `useAuthenticator` and
 * `PXEInitializer`) refuses `IS_TEST_ACCOUNT=true` on physical devices,
 * so this vault never produces a biometric prompt — on simulator,
 * `SecureKeysBridge.swift` skips biometric flags via
 * `#if targetEnvironment(simulator)`.
 */

import { SecureKeys } from "@obsidion/react-native-keys"
import type { MasterKeyVault } from "@obsidion/front-core"

const NOT_FOUND_MESSAGE = "Master secret key not found"

export class SecureKeysMasterKeyVault implements MasterKeyVault {
  /**
   * Load the stored MSK as hex, or `undefined` if no MSK has been
   * written. The underlying `SecureKeys.loadMasterSecret()` THROWS
   * `"Master secret key not found"` when the Keychain returns nil
   * (`packages/mobile/obsidion/react-native-keys/src/SecureKeys.ts:170`).
   * Catch ONLY that specific error string and convert to `undefined`;
   * all other errors (Keychain failure, JSI bridge failure, biometric
   * cancel on a misconfigured device) propagate so the caller can
   * distinguish "no MSK" from "MSK read failed."
   */
  async load(): Promise<string | undefined> {
    try {
      return await SecureKeys.loadMasterSecret()
    } catch (err) {
      if (err instanceof Error && err.message === NOT_FOUND_MESSAGE) {
        return undefined
      }
      throw err
    }
  }

  async store(hex: string): Promise<void> {
    await SecureKeys.storeMasterSecret(hex)
  }

  async exists(): Promise<boolean> {
    return await SecureKeys.masterSecretExists()
  }
}
