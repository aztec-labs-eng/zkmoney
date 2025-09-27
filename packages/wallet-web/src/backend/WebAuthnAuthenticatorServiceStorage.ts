import { IWebAuthnAuthenticatorServiceStorage } from "@obsidion/sdk"
import { AccountStorage, SecretKeyStorage } from "@obsidion/front-core"

export class WebAuthnAuthenticatorServiceStorageWeb
  implements IWebAuthnAuthenticatorServiceStorage
{
  constructor(private storeSecretKeyToLocalStorage: boolean) {}

  async getSecretKeyForWebAuthn(credentialId: string): Promise<string | undefined> {
    return await SecretKeyStorage.get().getSecretKey(credentialId)
  }

  async setSecretKeyForWebAuthn(credentialId: string, secretKey: string): Promise<void> {
    await SecretKeyStorage.get().setSecretKey(credentialId, secretKey)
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
    return this.storeSecretKeyToLocalStorage
  }
}
