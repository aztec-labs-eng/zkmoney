/**
 * P256 public key with X and Y coordinates
 * @deprecated - Secure Enclave signing keys are no longer used. Signing is now handled via passkeys.
 */
export type P256PublicKey = {
  publicKeyX: string
  publicKeyY: string
}

/**
 * P256 signature with R and S components
 * @deprecated - Secure Enclave signing keys are no longer used. Signing is now handled via passkeys.
 */
export type P256Signature = {
  r: string
  s: string
}

/**
 * Interface for Master Secret Key (MSK) operations only.
 * This is the active interface used by the mobile wallet.
 *
 * The MSK is stored in the iOS Keychain with biometric protection (Face ID / Touch ID).
 */
export interface ISecureKeysMSKAPI {
  /** Store the master secret key in the Keychain (Face ID / Touch ID gated) */
  storeMasterSecret(mskHex: string): Promise<void>
  /** Load the master secret key from the Keychain (Face ID / Touch ID gated) */
  loadMasterSecret(): Promise<string>
  /** Delete the master secret key from the Keychain */
  deleteMasterSecret(): Promise<boolean>
}

export interface ISecureKeysGrumpkinAPI {
  /** Store the Grumpkin private key in the Keychain (no biometric gate) */
  storeGrumpkinKey(hex: string): Promise<void>
  /** Load the Grumpkin private key from the Keychain */
  loadGrumpkinKey(): Promise<string | null>
  /** Check if a Grumpkin private key exists in the Keychain */
  grumpkinKeyExists(): Promise<boolean>
  /** Delete the Grumpkin private key from the Keychain */
  deleteGrumpkinKey(): Promise<boolean>
}

/**
 * Interface for the synced passkey identity map.
 *
 * One JSON string mapping passkey credentialIds to the usertag and L2 address
 * claimed with that passkey. Stored in the iOS Keychain with
 * kSecAttrSynchronizable (iCloud Keychain) and no biometric gate, so it
 * survives reinstall and syncs across devices on the same Apple account.
 */
export interface ISecureKeysPasskeyIdentityMapAPI {
  /** Store the full identity-map JSON document (overwrites the existing item) */
  storePasskeyIdentityMap(json: string): Promise<void>
  /** Load the identity-map JSON document, or null if none exists */
  loadPasskeyIdentityMap(): Promise<string | null>
  /** Delete the identity-map item (debugging / account-deletion only) */
  deletePasskeyIdentityMap(): Promise<boolean>
}

/**
 * Interface for the anonymous usage-metrics device id.
 *
 * A random UUID identifying this install for opt-in usage metrics — not a
 * secret and never derived from wallet data. Stored in the iOS Keychain with
 * kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly and no biometric gate:
 * reads never prompt, the item never syncs. Keychain items survive app
 * uninstall/reinstall on iOS, so the id may persist across reinstalls.
 */
export interface ISecureKeysMetricsDeviceIdAPI {
  /** Store the device id (overwrites the existing item) */
  storeMetricsDeviceId(value: string): Promise<void>
  /** Load the device id, or null if none exists */
  loadMetricsDeviceId(): Promise<string | null>
  /** Delete the device id item */
  deleteMetricsDeviceId(): Promise<boolean>
}

/**
 * Interface for the Secure Keys module (signing + MSK operations)
 * @deprecated - Use ISecureKeysMSKAPI instead. Signing key operations are no longer used;
 * the mobile wallet now uses passkeys via react-native-passkey for signing.
 */
export interface ISecureKeysModule {
  // Signing key operations (DEPRECATED - not used by mobile wallet)
  createKeyPair(alias: string): Promise<P256PublicKey>
  fetchPublicKey(alias: string): Promise<P256PublicKey>
  deleteKeyPair(alias: string): Promise<boolean>
  sign(alias: string, messageHex: string): Promise<P256Signature>
  hasKey(alias: string): Promise<boolean>
  // Master Secret Key operations (active)
  storeMasterSecret(mskHex: string): Promise<void>
  loadMasterSecret(): Promise<string>
  deleteMasterSecret(): Promise<boolean>
}
