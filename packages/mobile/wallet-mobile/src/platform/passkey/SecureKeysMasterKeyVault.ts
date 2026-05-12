/**
 * SecureKeysMasterKeyVault — production-mode `MasterKeyVault` for mobile.
 *
 * Wraps `SecureKeys.*MasterSecret`, which routes MSK reads/writes through
 * the iOS Keychain. On physical devices the read path is gated by
 * `[.biometryAny]` (`SecureKeysBridge.swift:566-568`), so the first cold
 * MSK read of every process surfaces a Face ID prompt. On simulator,
 * `SecureKeysBridge.swift` skips biometric flags via
 * `#if targetEnvironment(simulator)`.
 *
 * Used only when `IS_TEST_ACCOUNT=false`. Test mode
 * (`EXPO_PUBLIC_IS_TEST_ACCOUNT=true`) uses
 * `TestModeAsyncStorageMasterKeyVault` instead, which keeps the MSK in
 * plain AsyncStorage with no biometric gating — the wallet does not
 * touch this class in test mode at all. The wrapper itself is stateless
 * and safe to construct at multiple sites; `SecureKeys` is the singleton.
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
