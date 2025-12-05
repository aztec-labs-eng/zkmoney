/**
 * Public key returned from Secure Enclave operations
 */
export interface P256PublicKey {
  publicKeyX: string // Hex string (32 bytes)
  publicKeyY: string // Hex string (32 bytes)
}

/**
 * ECDSA signature returned from Secure Enclave signing
 */
export interface P256Signature {
  r: string // Hex string (32 bytes)
  s: string // Hex string (32 bytes)
}

/**
 * Interface for the Secure Enclave native module
 */
export interface ISecureEnclaveModule {
  /**
   * Create a new P256 key pair in the Secure Enclave
   * Prompts for biometric authentication (FaceID/TouchID)
   */
  createKeyPair(alias: string): Promise<P256PublicKey>

  /**
   * Fetch the public key for an existing key pair
   */
  fetchPublicKey(alias: string): Promise<P256PublicKey>

  /**
   * Delete a key pair from the Secure Enclave
   */
  deleteKeyPair(alias: string): Promise<boolean>

  /**
   * Sign a message using the Secure Enclave
   * Prompts for biometric authentication (FaceID/TouchID)
   * @param alias - Key alias
   * @param messageHex - Message to sign as hex string (without 0x prefix)
   */
  sign(alias: string, messageHex: string): Promise<P256Signature>

  /**
   * Check if a key pair exists for the given alias
   */
  hasKey(alias: string): Promise<boolean>
}

/**
 * Default key alias for Obsidion wallet
 */
export const DEFAULT_KEY_ALIAS = "obsidion_p256_key"

