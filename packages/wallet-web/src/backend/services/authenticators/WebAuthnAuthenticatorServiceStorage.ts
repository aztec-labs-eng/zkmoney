import { AztecAddress } from "@aztec/aztec.js"
import { IWebAuthnAuthenticatorServiceStorage } from "@obsidion/kernel"
import { AccountStorage, AddressStorage } from "../storages"

const SECRET_KEY_STORAGE_KEY = "obsidion_secret_keys_in_passkey"

export class WebAuthnAuthenticatorServiceStorageWeb
  implements IWebAuthnAuthenticatorServiceStorage
{
  getSecretKeyForWebAuthn(credentialId: string): string | undefined {
    // return getSecretKeyFromLocalStorage(credentialId)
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
    return AccountStorage.getWebAuthnDataForCurrentAccount()
  }

  getIsSecretKeyStoredToLocalStorage(): boolean {
    return import.meta.env.VITE_STORE_SECRET_KEY_TO_LOCAL_STORAGE === "true"
  }
}

// function storeSecretKeyToLocalStorage(credentialId: string, secretKey: string) {
//   const existingKeys = localStorage.getItem(SECRET_KEY_STORAGE_KEY)
//   const secretKeys = existingKeys ? JSON.parse(existingKeys) : {}
//   secretKeys[credentialId] = secretKey
//   localStorage.setItem(SECRET_KEY_STORAGE_KEY, JSON.stringify(secretKeys))
// }

// export function getSecretKeyFromLocalStorage(credentialId: string): string | undefined {
//   const secretKeys = localStorage.getItem(SECRET_KEY_STORAGE_KEY)
//   if (!secretKeys) return undefined
//   const parsedKeys = JSON.parse(secretKeys)
//   return parsedKeys[credentialId]
// }
