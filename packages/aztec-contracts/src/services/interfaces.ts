import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Fr } from "@aztec/foundation/fields"
import { ObsidionAuthenticatorInterface } from "../obsidion/authenticators/index.js"

export interface ObsidionAuthenticatorService {
  getModuleAddress(): Promise<AztecAddress | undefined>
  getAuthenticator(): Promise<ObsidionAuthenticatorInterface | undefined>
  getSecretKey(): Promise<Fr | undefined>
  recoverAuthenticator(): Promise<
    { authenticator: ObsidionAuthenticatorInterface; secretkey?: string } | undefined
  >
  createAuthenticator(
    addressIndex: string,
    secretKey: string,
  ): Promise<ObsidionAuthenticatorInterface | undefined>
  clearAuthenticator(): void
}

export interface IDevModeAuthenticatorServiceStorage {
  getDevKeyForCurrentAccount(): Promise<string | undefined>
  setDevKeyForCurrentAccount(key: string): void
}

export interface IWebAuthnAuthenticatorServiceStorage {
  getSecretKeyForWebAuthn(credentialId: string): Promise<string | undefined>
  setSecretKeyForWebAuthn(credentialId: string, key: string): Promise<void>
  getIsSecretKeyStoredToLocalStorage(): boolean

  getWebAuthnCredentialForCurrentAccount(): Promise<
    | {
        credentialId: string
        pubkey: string
      }
    | undefined
  >
}
