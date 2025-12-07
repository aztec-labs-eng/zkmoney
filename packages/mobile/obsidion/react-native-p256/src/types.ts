/**
 * P256 public key with X and Y coordinates
 */
export type P256PublicKey = {
  publicKeyX: string
  publicKeyY: string
}

/**
 * P256 signature with R and S components
 */
export type P256Signature = {
  r: string
  s: string
}

/**
 * Interface for the Secure Enclave module
 */
export interface ISecureEnclaveModule {
  createKeyPair(alias: string): Promise<P256PublicKey>
  fetchPublicKey(alias: string): Promise<P256PublicKey>
  deleteKeyPair(alias: string): Promise<boolean>
  sign(alias: string, messageHex: string): Promise<P256Signature>
  hasKey(alias: string): Promise<boolean>
}
