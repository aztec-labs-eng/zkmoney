/**
 * TestModeAsyncStorageMasterKeyVault — `MasterKeyVault` impl for
 * `EXPO_PUBLIC_IS_TEST_ACCOUNT=true` mode only.
 *
 * Stores the MSK as plain hex in AsyncStorage under `test_msk_hex`, with
 * NO biometric gating. Production mode keeps using
 * `SecureKeysMasterKeyVault` (Keychain + `[.biometryAny]`). This impl
 * exists so on-device automated runs (Maestro, smoke tests on physical
 * devices) don't hit a Face ID prompt every cold boot — the test K256
 * signing key already lives in plain AsyncStorage at `test_k256_private_key`,
 * so this does not lower the test-mode security floor.
 *
 * Deliberately NOT re-exported from `passkey/index.ts`'s barrel — direct
 * file-path imports only. This keeps the test-only impl off the public
 * `../platform` import surface so a future caller can't accidentally
 * reach for it via the same import line that imports production-mode
 * symbols. See `useAuthenticator.ts` and `app/_layout.tsx` for the
 * sanctioned consumers.
 *
 * `resetApp.ts:13` wipes this entry via `AsyncStorage.clear()`. Backup
 * note: AsyncStorage on iOS is unencrypted SQLite/file-backed and is
 * captured by iCloud Backup unless `NSURLIsExcludedFromBackupKey` is
 * set; that's acceptable here ONLY because U4's release-mode assertion
 * in `config.ts` ensures `IS_TEST_ACCOUNT=true` cannot reach a
 * production binary. iOS-only today; revisit Android-side
 * encryption-at-rest before enabling there.
 */

import AsyncStorage from "@react-native-async-storage/async-storage"
import type { MasterKeyVault } from "@obsidion/front-core"

const MSK_STORAGE_KEY = "test_msk_hex"

export class TestModeAsyncStorageMasterKeyVault implements MasterKeyVault {
  /**
   * Load the stored MSK hex, or `undefined` when nothing has been written.
   * `AsyncStorage.getItem` returns `null` for an unset key — translate
   * that to `undefined` to satisfy the `MasterKeyVault.load()` contract.
   * Backing-store rejections propagate so the caller can distinguish
   * "no MSK" from "MSK read failed" — `TestAlphaAuthService.recoverPasskey`
   * and `getSecretKey`'s partial-state detection both depend on that
   * distinction.
   */
  async load(): Promise<string | undefined> {
    const value = await AsyncStorage.getItem(MSK_STORAGE_KEY)
    return value ?? undefined
  }

  async store(hex: string): Promise<void> {
    await AsyncStorage.setItem(MSK_STORAGE_KEY, hex)
  }

  async exists(): Promise<boolean> {
    return (await AsyncStorage.getItem(MSK_STORAGE_KEY)) !== null
  }
}
