import { Fr } from "@aztec/aztec.js/fields"
import { AlphaAuthProvider } from "./AlphaAuthProvider.js"

/**
 * Platform-agnostic service interface for alpha account auth.
 *
 * Encapsulates passkey creation/recovery, secret-key management,
 * and construction of an AlphaAuthProvider ready for signing.
 *
 * Mobile implements this with react-native-passkey + SecureKeys (iOS Keychain).
 * Browser implements this with viem's toWebAuthnAccount + localStorage.
 */
export interface AlphaAuthService {
  /** Build an AlphaAuthProvider from the stored credential for the current account. */
  getAuthProvider(): Promise<AlphaAuthProvider | undefined>

  /** Get the Aztec secret key (MSK) from platform-specific secure storage. */
  getSecretKey(): Promise<Fr | undefined>

  /**
   * Derive a 32-byte symmetric key bound to the MSK and a domain string.
   * Implementations MUST use poseidon2 with a domain-separator selector
   * (see `DOMAIN_SEPARATORS` in front-core's `derived-key-domains.ts`).
   * The derived key is used by `MskDerivedCryptoProvider` to encrypt
   * persistent stores (e.g. `PendingTxStore`, `TxRaceStorage`).
   *
   * Throws if the MSK is not available or the domain is unknown.
   */
  getDerivedKey(domain: string): Promise<Uint8Array>

  /**
   * Create a new signing credential and return the MSK bound to it.
   *
   * The implementation OWNS the MSK's origin — callers never supply one:
   * - Mobile derives it from the credential's WebAuthn PRF output (and
   *   throws when the authenticator doesn't support PRF), so the secret is
   *   always regenerable from the passkey itself.
   * - The test-mode service mints a random MSK internally (no credential
   *   exists to derive from) — test-only.
   *
   * Rotation: when an MSK is already cached (signing-key recovery), the
   * existing MSK is kept and returned; the new credential only replaces
   * the signer. Rotation callers MUST warm the MSK cache first (via
   * `getSecretKey()`) — a cold cache always means a fresh account.
   */
  createPasskey(
    accountName: string,
    updateStatus?: (status: string) => void,
  ): Promise<{
    authProvider: AlphaAuthProvider
    credentialId: string
    pubkey: string // hex-encoded x||y (64 bytes = 128 hex chars)
    /** The MSK the implementation derived and persisted. */
    secretKey: Fr
  }>

  /**
   * Recover an existing passkey and regenerate the MSK from it.
   * Returns an auth provider, the secret key, and credential metadata.
   *
   * The MSK MUST be regenerated from the credential itself (WebAuthn PRF
   * with the fixed salt on mobile) — never from local state alone — so
   * login works wherever the credential is available.
   *
   * When `credentialId` is provided, implementations MUST constrain the
   * platform authenticator to that credential (WebAuthn `allowCredentials`)
   * so the OS sheet doesn't offer unrelated passkeys.
   */
  recoverPasskey(credentialId?: string): Promise<{
    authProvider: AlphaAuthProvider
    secretKey: Fr
    credentialId: string
    pubkey: string
  }>

  /** Clear any cached auth provider (e.g. when switching accounts). */
  clear(): void
}
