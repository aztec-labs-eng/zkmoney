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
   * Create a new passkey credential and persist the MSK.
   * Returns an auth provider plus credential metadata for AccountStorage.
   */
  createPasskey(
    secretKey: string,
    accountName: string,
    updateStatus?: (status: string) => void,
  ): Promise<{
    authProvider: AlphaAuthProvider
    credentialId: string
    pubkey: string // hex-encoded x||y (64 bytes = 128 hex chars)
  }>

  /**
   * Recover an existing passkey and retrieve the MSK.
   * Returns an auth provider, the secret key, and credential metadata.
   */
  recoverPasskey(): Promise<{
    authProvider: AlphaAuthProvider
    secretKey: Fr
    credentialId: string
    pubkey: string
  }>

  /** Clear any cached auth provider (e.g. when switching accounts). */
  clear(): void
}
