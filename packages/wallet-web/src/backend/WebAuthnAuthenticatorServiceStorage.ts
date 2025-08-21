import { IWebAuthnAuthenticatorServiceStorage } from "@obsidion/sdk"
import { AccountStorage } from "@obsidion/front-core"

export const SECRET_KEY_STORAGE_KEY = "obsidion_secret_keys_in_passkey"

export class WebAuthnAuthenticatorServiceStorageWeb
  implements IWebAuthnAuthenticatorServiceStorage
{
  getSecretKeyForWebAuthn(credentialId: string): string | undefined {
    const secretKeys = localStorage.getItem(SECRET_KEY_STORAGE_KEY)
    if (!secretKeys) return undefined
    const parsedKeys = JSON.parse(secretKeys)
    return parsedKeys[credentialId]
  }

  setSecretKeyForWebAuthn(credentialId: string, secretKey: string): void {
    const existingKeys = localStorage.getItem(SECRET_KEY_STORAGE_KEY)
    const secretKeys = existingKeys ? JSON.parse(existingKeys) : {}
    secretKeys[credentialId] = secretKey
    localStorage.setItem(SECRET_KEY_STORAGE_KEY, JSON.stringify(secretKeys))
  }

  async getWebAuthnCredentialForCurrentAccount(): Promise<
    | {
        credentialId: string
        pubkey: string
      }
    | undefined
  > {
    return await AccountStorage.get().getWebAuthnDataForCurrentAccount()
  }

  getIsSecretKeyStoredToLocalStorage(): boolean {
    return import.meta.env.VITE_STORE_SECRET_KEY_TO_LOCAL_STORAGE === "true"
  }
}
