import { IWebAuthnAuthenticatorServiceStorage } from "@obsidion/sdk"
import { AccountStorage } from "@obsidion/front-core"

/**
 * PasskeyAuthenticatorServiceStorageMobile - Storage adapter for MobilePasskeyAuthenticatorService
 *
 * Implements IWebAuthnAuthenticatorServiceStorage using AccountStorage (which uses AsyncStorage).
 *
 * NOTE: The secret key methods (getSecretKeyForWebAuthn, setSecretKeyForWebAuthn) are
 * intentionally implemented as no-ops because MobilePasskeyAuthenticatorService does NOT
 * use them. On mobile, the Aztec secret key is managed separately via SecureKeys (MSK)
 * in the iOS Keychain.
 */
export class PasskeyAuthenticatorServiceStorageMobile
  implements IWebAuthnAuthenticatorServiceStorage
{
  /**
   * Get the WebAuthn credential for the current account.
   * Used by MobilePasskeyAuthenticatorService.getAuthenticator() to reconstruct
   * the WebAuthnAuthenticator from stored credential data.
   */
  async getWebAuthnCredentialForCurrentAccount(): Promise<
    | {
        credentialId: string
        pubkey: string
      }
    | undefined
  > {
    return await AccountStorage.get().getWebAuthnDataForCurrentAccount()
  }

  /**
   * Get secret key for WebAuthn credential.
   *
   * NOTE: This is a NO-OP on mobile. The secret key is NOT stored in the credential
   * or AsyncStorage. It's managed separately via SecureKeys MSK in the iOS Keychain.
   *
   * @param _credentialId - Unused on mobile
   * @returns undefined - Secret key is accessed via SecureKeys.loadMasterSecret()
   */
  async getSecretKeyForWebAuthn(_credentialId: string): Promise<string | undefined> {
    // NO-OP: On mobile, secret key is in SecureKeys (MSK), not here
    return undefined
  }

  /**
   * Set secret key for WebAuthn credential.
   *
   * NOTE: This is a NO-OP on mobile. The secret key is NOT stored in the credential
   * or AsyncStorage. It's managed separately via SecureKeys MSK in the iOS Keychain.
   *
   * @param _credentialId - Unused on mobile
   * @param _secretKey - Unused on mobile
   */
  async setSecretKeyForWebAuthn(_credentialId: string, _secretKey: string): Promise<void> {
    // NO-OP: On mobile, secret key is stored via SecureKeys.storeMasterSecret()
    // This method is never called by MobilePasskeyAuthenticatorService
  }

  /**
   * Check if secret key is stored to local storage.
   *
   * Always returns false for mobile because:
   * - The secret key is NOT in AsyncStorage
   * - It's in the iOS Keychain via SecureKeys MSK
   * - MobilePasskeyAuthenticatorService.getSecretKey() reads from SecureKeys
   */
  getIsSecretKeyStoredToLocalStorage(): boolean {
    return false
  }
}
