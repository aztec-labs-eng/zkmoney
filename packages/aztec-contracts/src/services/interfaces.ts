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

/**
 * Public key returned from Secure Enclave operations
 */
export interface EcdsaR256PublicKeyData {
  publicKeyX: string // Hex string (32 bytes)
  publicKeyY: string // Hex string (32 bytes)
}

/**
 * Signature returned from Secure Enclave signing
 */
export interface EcdsaR256SignatureData {
  r: string // Hex string (32 bytes)
  s: string // Hex string (32 bytes)
}

/**
 * Interface for the Secure Enclave native module
 * Implemented by react-native-p256 on iOS
 */
export interface ISecureEnclaveAPI {
  createKeyPair(alias: string): Promise<EcdsaR256PublicKeyData>
  fetchPublicKey(alias: string): Promise<EcdsaR256PublicKeyData>
  deleteKeyPair(alias: string): Promise<boolean>
  sign(alias: string, messageHex: string): Promise<EcdsaR256SignatureData>
  hasKey(alias: string): Promise<boolean>
}

/**
 * Storage interface for EcdsaR256 authenticator service
 */
export interface IEcdsaR256AuthenticatorServiceStorage {
  getEcdsaR256KeyForCurrentAccount(): Promise<EcdsaR256PublicKeyData | undefined>
  setEcdsaR256KeyForCurrentAccount(key: EcdsaR256PublicKeyData): Promise<void>
}
