/**
 * The phone key: a P-256 key in the Secure Enclave or Android's Keystore that Face ID or a
 * fingerprint approves. The account lists it as a second key, as a backup passkey, and it signs
 * payments on this phone with no passkey sheet. The page and the app's native module trade these;
 * the app's JavaScript never holds the secret.
 */

/**
 * The phone key in one slot, read with no prompt. Each account on the phone has a slot of its own:
 * a hash of its master key as 32 hex characters (`phoneKeySlot`). The empty slot holds the one key
 * a phone made before accounts had slots.
 */
export interface PhoneKeyState {
  /**
   * `invalidated` when the phone's Face ID or fingerprints changed since the key was made, so it
   * can no longer sign. `unavailable` while Face ID can't approve it, such as when it is off for
   * the app or locked out, though the key stays.
   */
  state: "none" | "ready" | "invalidated" | "unavailable"
  /** Base64url, absent with `none`. */
  credentialId?: string
  /** 64 bytes x‖y hex, absent with `none`. */
  pubkey?: string
}

/**
 * A phone key the app has just made, with one Face ID glance or fingerprint. Its secret stands in
 * for a passkey's PRF output: the page seals the account's master key to it, as it does to a
 * backup passkey's.
 */
export interface MadePhoneKey {
  /** 16 bytes, base64url: `zkpk`, which names a phone key on the account, then 12 random bytes. */
  credentialId: string
  /** 64 bytes x‖y hex. */
  pubkey: string
  /** 32 random bytes hex, which the phone keeps under the same Face ID or fingerprint. */
  secret: string
}
