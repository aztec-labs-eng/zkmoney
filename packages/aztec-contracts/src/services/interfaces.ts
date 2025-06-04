import { AztecAddress, Fr } from "@aztec/aztec.js"
import { KernelAuthenticatorInterface } from "../kernel/authenticators/index.js"

export interface KernelAuthenticatorService {
  getModuleAddress(): Promise<AztecAddress | undefined>
  getAuthenticator(): Promise<KernelAuthenticatorInterface | undefined>
  getSecretKey(): Promise<Fr | undefined>
  recoverAuthenticator(): Promise<
    { authenticator: KernelAuthenticatorInterface; secretkey?: string } | undefined
  >
  createAuthenticator(
    addressIndex: string,
    secretKey: string,
  ): Promise<KernelAuthenticatorInterface | undefined>
  clearAuthenticator(): void
}

export interface IDevModeAuthenticatorServiceStorage {
  getDevKeyForCurrentAccount(): string | undefined
  setDevKeyForCurrentAccount(key: string): void
}

export interface IWebAuthnAuthenticatorServiceStorage {
  getSecretKeyForWebAuthn(credentialId: string): string | undefined
  setSecretKeyForWebAuthn(credentialId: string, key: string): void
  getIsSecretKeyStoredToLocalStorage(): boolean

  getWebAuthnCredentialForCurrentAccount():
    | {
        credentialId: string
        pubkey: string
      }
    | undefined
}
