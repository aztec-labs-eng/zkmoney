import { Fr } from "@aztec/aztec.js/fields"
import type { PrfSlot } from "@obsidion/core/types"
import { AlphaAuthProvider } from "./AlphaAuthProvider.js"

/** Both candidate MSKs from a dual-salt recovery, one per PRF slot. */
export type RecoverCandidates = { first?: Fr; second?: Fr }

/**
 * Result of `recoverPasskey`. The service produces BOTH slot candidates (an
 * assertion carries no AAGUID, so the slot cannot be re-derived here) plus the
 * persisted slot/address; it deliberately does NOT reseed the Keychain or seed
 * any cache. The caller derives each candidate's account address, verifies it
 * against `expectedAddress`, and only then calls `commitSecret`.
 */
export type RecoverPasskeyResult = {
  authProvider: AlphaAuthProvider
  credentialId: string
  pubkey: string
  candidates: RecoverCandidates
  /** Slot the persisted record prefers; `"first"` when no slot was stored. */
  preferredSlot: PrfSlot
  /** Whether a slot was actually persisted (vs the `"first"` default). Diagnostic/ordering only. */
  hasPersistedSlot: boolean
  /**
   * `"webauthn"` (all production recovery) ALWAYS requires an `expectedAddress`
   * match before commit, even when only one slot came back. `"test"` may commit
   * a single minted candidate without an address.
   */
  candidateSource: "webauthn" | "test"
  /** Canonical L2 address recorded at create, for verify-before-commit. */
  expectedAddress?: string
  /**
   * Which authenticator roots this credential. A `"security-key"` has a single
   * deterministic PRF slot, so the caller may commit without an `expectedAddress`
   * (guarded by "no current wallet"); `"platform"` ALWAYS requires the match.
   */
  authenticatorType?: "platform" | "security-key"
}

/** Recovery breadcrumb persisted at create (and on rotation, with `isMskRoot:false`). */
export type RecoveryMetadata = {
  credentialId: string
  l2Address: string
  pubkey: string
  prfSlot?: PrfSlot
  prfAaguid?: string
  /** Only the root onboarding credential's PRF reproduces the account MSK. */
  isMskRoot: boolean
  /** Which authenticator created the credential (mobile; default `"platform"` when absent). */
  authenticatorType?: "platform" | "security-key"
}

/** Input to the commit step — reseeds the Keychain and seeds the caches. */
export type CommitSecretInput = {
  secretKey: Fr
  authProvider: AlphaAuthProvider
}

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
   * - Mobile derives it from the credential's WebAuthn PRF output (and throws
   *   when the authenticator doesn't support PRF), choosing and returning the
   *   provider-correct PRF slot (`prfSlot`) and AAGUID (`prfAaguid`).
   * - The test-mode service mints a random MSK internally (no credential
   *   exists to derive from) — test-only; `prfSlot`/`prfAaguid` are absent.
   *
   * Does NOT persist the MSK or seed any cache — the caller MUST persist the
   * recovery metadata (`recordRecoveryMetadata`, REQUIRED) and then commit the
   * secret (`commitSecret`) once the account address is known. This ordering
   * guarantees a recovery record exists before the MSK is committed.
   *
   * Rotation: when an MSK is already cached (signing-key recovery), the
   * existing MSK is kept and returned; the new credential only replaces the
   * signer. Rotation callers MUST warm the MSK cache first (via `getSecretKey()`)
   * — a cold cache always means a fresh account — and persist the rotated
   * credential with `isMskRoot:false`.
   */
  createPasskey(
    accountName: string,
    updateStatus?: (status: string) => void,
    opts?: { mode?: "combined" | "platform" | "security-key" },
  ): Promise<{
    authProvider: AlphaAuthProvider
    credentialId: string
    pubkey: string // hex-encoded x||y (64 bytes = 128 hex chars)
    /** The MSK the implementation derived (NOT yet persisted — see `commitSecret`). */
    secretKey: Fr
    /** PRF slot chosen from the provider AAGUID (mobile only). */
    prfSlot?: PrfSlot
    /** Provider AAGUID the slot was chosen from (mobile only). */
    prfAaguid?: string
    /** Which authenticator created the credential (mobile; default `"platform"`). */
    authenticatorType?: "platform" | "security-key"
  }>

  /**
   * Persist the recovery breadcrumb (slot/AAGUID/address) for a credential.
   * Mobile writes the iCloud-synced identity map; the test service is a no-op.
   * REQUIRED at create (the caller aborts onboarding on failure) so the record
   * is never simply absent on the original device.
   */
  recordRecoveryMetadata(meta: RecoveryMetadata): Promise<void>

  /**
   * Commit a verified MSK: reseed the Keychain (mobile) / vault (test) and seed
   * the MSK + provider caches. The ONLY place the secret is persisted and caches
   * are mutated — recover never reseeds until the caller has verified the
   * candidate's derived address against the stored one.
   */
  commitSecret(input: CommitSecretInput): Promise<void>

  /**
   * Recover an existing passkey and produce BOTH MSK candidates WITHOUT
   * committing. Fails closed when the looked-up record is `isMskRoot:false`
   * (a rotated signing credential whose PRF does not reproduce the account MSK).
   *
   * The MSK MUST be regenerated from the credential itself (WebAuthn PRF with
   * the fixed salt on mobile) — never from local state alone — so login works
   * wherever the credential is available. The caller selects and commits the
   * candidate whose derived address matches `expectedAddress`.
   *
   * When `credentialId` is provided (account-picker), implementations MUST
   * pre-resolve the authenticator type + pubkey from the synced record and
   * constrain the assertion to that credential (WebAuthn `allowCredentials`) so
   * the OS sheet doesn't offer unrelated passkeys. With no `credentialId`
   * (fresh-discovery), the implementation may present a combined sheet and read
   * the type back from the resolved credential's class.
   */
  recoverPasskey(credentialId?: string): Promise<RecoverPasskeyResult>

  /** Clear any cached auth provider (e.g. when switching accounts). */
  clear(): void
}
