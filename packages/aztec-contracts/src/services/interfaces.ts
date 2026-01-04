import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Fr } from "@aztec/aztec.js/fields"
import { ExecutionPayload } from "@aztec/stdlib/tx"
import { ObsidionAuthenticatorInterface } from "../obsidion/authenticators/index.js"

export interface ObsidionAuthenticatorService {
  getAuthenticator(): Promise<ObsidionAuthenticatorInterface | undefined>
  getSecretKey(): Promise<Fr | undefined>
  recoverAuthenticator(): Promise<
    { authenticator: ObsidionAuthenticatorInterface; secretkey?: string } | undefined
  >
  createAuthenticator(
    addressIndex: string,
    secretKey: string,
    updateStatus?: (status: string) => void,
  ): Promise<ObsidionAuthenticatorInterface | undefined>
  clearAuthenticator(): void

  // Contract query methods for authenticator module
  // Contract query methods for authenticator module
  /**
   * Get the next available pubkey index from the authenticator module.
   * @param accountAddress - The account address to query for
   * @param authenticatorAddress - Optional: defaults to service's current module address
   * @returns The next available pubkey index (>= 1)
   */
  getLatestPubkeyIndex(
    accountAddress: AztecAddress,
    authenticatorAddress?: AztecAddress,
  ): Promise<bigint>

  /**
   * Find the index of a specific pubkey in the authenticator module.
   * @param accountAddress - The account address to query for
   * @param pubkeyX - X coordinate of the pubkey (32 bytes)
   * @param pubkeyY - Y coordinate of the pubkey (32 bytes)
   * @param authenticatorAddress - Optional: defaults to service's current module address
   * @returns The pubkey index if found, undefined if not installed
   */
  getPubkeyIndex(
    accountAddress: AztecAddress,
    pubkeyX: Buffer,
    pubkeyY: Buffer,
    authenticatorAddress?: AztecAddress,
  ): Promise<bigint | undefined>

  // Contract call methods for authenticator module
  /**
   * Create an install call payload to install a pubkey on the authenticator module.
   * @param pubkeyX - X coordinate of the pubkey (32 bytes)
   * @param pubkeyY - Y coordinate of the pubkey (32 bytes)
   * @param pubkeyIndex - The index to install the pubkey at
   * @param authenticatorAddress - Optional: defaults to service's current module address
   * @returns ExecutionPayload for the install call
   */
  getInstallCall(
    pubkeyX: Buffer,
    pubkeyY: Buffer,
    pubkeyIndex: bigint,
    authenticatorAddress?: AztecAddress,
  ): Promise<ExecutionPayload>

  /**
   * Create an uninstall call payload to uninstall a pubkey from the authenticator module.
   * @param pubkeyIndex - The index of the pubkey to uninstall
   * @param authenticatorAddress - Optional: defaults to service's current module address
   * @returns ExecutionPayload for the uninstall call
   */
  getUninstallCall(
    pubkeyIndex: bigint,
    authenticatorAddress?: AztecAddress,
  ): Promise<ExecutionPayload>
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
 * Public key returned from Secure Keys operations
 */
export interface EcdsaR256PublicKeyData {
  publicKeyX: string // Hex string (32 bytes)
  publicKeyY: string // Hex string (32 bytes)
}

/**
 * Signature returned from Secure Keys signing
 */
export interface EcdsaR256SignatureData {
  r: string // Hex string (32 bytes)
  s: string // Hex string (32 bytes)
}

/**
 * Interface for the Secure Keys native module
 * Implemented by react-native-keys on iOS
 * @deprecated - Use ISecureKeysMSKAPI for MSK-only operations
 */
export interface ISecureKeysAPI {
  // Signing key operations (Secure Enclave P256)
  createKeyPair(alias: string): Promise<EcdsaR256PublicKeyData>
  fetchPublicKey(alias: string): Promise<EcdsaR256PublicKeyData>
  deleteKeyPair(alias: string): Promise<boolean>
  sign(alias: string, messageHex: string): Promise<EcdsaR256SignatureData>
  hasKey(alias: string): Promise<boolean>
  // Master Secret Key (MSK) operations (global, not per-alias)
  storeMasterSecret(mskHex: string): Promise<void>
  loadMasterSecret(): Promise<string>
  masterSecretExists(): Promise<boolean>
  deleteMasterSecret(): Promise<boolean>
}

/**
 * Interface for Master Secret Key (MSK) operations only.
 * Used by MobilePasskeyAuthenticatorService where signing is handled via passkeys,
 * but the Aztec secret key is still stored in iOS Keychain with biometric protection.
 */
export interface ISecureKeysMSKAPI {
  /** Store the master secret key in the Keychain (Face ID / Touch ID gated) */
  storeMasterSecret(mskHex: string): Promise<void>
  /** Load the master secret key from the Keychain (Face ID / Touch ID gated) */
  loadMasterSecret(): Promise<string>
  /** Check if a master secret key exists in the Keychain */
  masterSecretExists(): Promise<boolean>
  /** Delete the master secret key from the Keychain */
  deleteMasterSecret(): Promise<boolean>
}

/**
 * Storage interface for EcdsaR256 authenticator service
 */
export interface IEcdsaR256AuthenticatorServiceStorage {
  getEcdsaR256KeyForCurrentAccount(): Promise<EcdsaR256PublicKeyData | undefined>
  setEcdsaR256KeyForCurrentAccount(key: EcdsaR256PublicKeyData): Promise<void>
}
