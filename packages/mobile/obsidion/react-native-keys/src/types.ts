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
 * Interface for the Secure Keys module (signing + MSK operations)
 */
export interface ISecureKeysModule {
  // Signing key operations
  createKeyPair(alias: string): Promise<P256PublicKey>
  fetchPublicKey(alias: string): Promise<P256PublicKey>
  deleteKeyPair(alias: string): Promise<boolean>
  sign(alias: string, messageHex: string): Promise<P256Signature>
  hasKey(alias: string): Promise<boolean>
  // Master Secret Key operations
  storeMasterSecret(mskHex: string): Promise<void>
  loadMasterSecret(): Promise<string>
  masterSecretExists(): Promise<boolean>
  deleteMasterSecret(): Promise<boolean>
}
