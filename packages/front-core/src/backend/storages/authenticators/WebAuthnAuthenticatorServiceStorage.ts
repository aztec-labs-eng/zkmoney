import { IWebAuthnAuthenticatorServiceStorage } from "@obsidion/kernel"
import { AccountStorage } from "../../storages"

export const SECRET_KEY_STORAGE_KEY = "obsidion_secret_keys_in_passkey"

export class WebAuthnAuthenticatorServiceStorageWeb
  implements IWebAuthnAuthenticatorServiceStorage
{
  constructor(
    private accountStorage: AccountStorage,
    private storeSecretKeyToLocalStorage: boolean,
  ) {}

  getSecretKeyForWebAuthn(credentialId: string): string | undefined {
    const secretKeys = localStorage.getItem(SECRET_KEY_STORAGE_KEY)
    if (!secretKeys) return undefined
    const parsedKeys = JSON.parse(secretKeys)
    return parsedKeys[credentialId]
  }

  setSecretKeyForWebAuthn(credentialId: string, secretKey: string): void {
    // storeSecretKeyToLocalStorage(credentialId, secretKey)
    const existingKeys = localStorage.getItem(SECRET_KEY_STORAGE_KEY)
    const secretKeys = existingKeys ? JSON.parse(existingKeys) : {}
    secretKeys[credentialId] = secretKey
    localStorage.setItem(SECRET_KEY_STORAGE_KEY, JSON.stringify(secretKeys))
  }

  getWebAuthnCredentialForCurrentAccount():
    | {
        credentialId: string
        pubkey: string
      }
    | undefined {
    return this.accountStorage.getWebAuthnDataForCurrentAccount()
  }

  getIsSecretKeyStoredToLocalStorage(): boolean {
    return this.storeSecretKeyToLocalStorage
  }
}
