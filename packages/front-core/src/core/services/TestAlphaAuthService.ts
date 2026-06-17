import { Fr } from "@aztec/aztec.js/fields"
import {
  AlphaAuthProvider,
  AlphaAuthService,
  EcdsaK256AlphaAuthProvider,
  RecoverPasskeyResult,
  RecoveryMetadata,
  CommitSecretInput,
} from "@obsidion/sdk"
import type { IStorageAdapter } from "../storages/adapter"
import { DOMAIN_SEPARATORS } from "../storages/derived-key-domains"
import { deriveKeyFromSecret } from "../storages/deriveKeyFromSecret"
import type { MasterKeyVault } from "./MasterKeyVault"

const TEST_K256_KEY = "test_k256_private_key"

/**
 * Test-only auth service that uses ECDSA K256 signing instead of
 * WebAuthn/passkeys. The K256 signing key stays in plain storage via
 * the injected `IStorageAdapter`; the MSK lives behind the injected
 * `MasterKeyVault`. The vault implementation is supplied by the host
 * platform and decides the storage backend — the wallet-mobile build
 * currently injects `TestModeAsyncStorageMasterKeyVault` (plain
 * AsyncStorage, no biometric gating) so on-device automation never
 * triggers a Face ID prompt; production mode uses
 * the iOS Keychain via `SecureKeys.*` (biometric-gated) and is
 * not constructed by this class.
 *
 * Use with EXPO_PUBLIC_IS_TEST_ACCOUNT=true for E2E testing with Maestro.
 *
 * Singleton accessor: boot ordering was previously circular —
 * `PXEInitializer` waited for the auth service, but `useAuthenticator`
 * only constructs it once `obsidionWallet` exists, and `obsidionWallet`
 * is only set after `initializePXE` resolves. The `get(storage, vault)`
 * accessor lets both call sites share the same instance without
 * coupling their construction order.
 *
 * MSK cache lifetime: process-lifetime, dropped only on explicit
 * `clear()` or process death. See `MobileAlphaAuthService` for the
 * underlying rationale (avoiding biometric re-prompts on AppState
 * transitions when a Keychain-gated vault is in play). The current
 * test-mode vault is unprompted, so the cache primarily eliminates
 * redundant vault reads rather than biometric noise — but the cache
 * discipline is the same either way.
 */
export class TestAlphaAuthService implements AlphaAuthService {
  private static instance: TestAlphaAuthService | undefined
  private cachedProvider: AlphaAuthProvider | undefined

  // Process-lifetime MSK + derived-key cache. Eliminates redundant
  // vault reads on every encrypted-storage write, cancel/speedup-prove
  // call, and similar per-action paths. With a Keychain-backed vault
  // (production mode via `MobileAlphaAuthService`) each redundant read
  // would cost a biometric prompt; with the current AsyncStorage-backed
  // test vault it costs only an I/O round-trip — the cache discipline
  // is correct in both cases.
  //
  // Stored as bytes (not Fr) so we can defensively copy on read.
  // Upstream `Fr.value` is publicly mutable and `Fr.toBuffer()` returns
  // the backing array — handing the cached Fr to callers would let a
  // mistaken mutation poison every future cache hit.
  private cachedMSK: Uint8Array | undefined
  private cachedDerivedKeys: Map<string, Uint8Array> = new Map()

  // In-flight de-duplication. Two parallel consumers racing the cold
  // cache would otherwise issue two `vault.load()` calls — costly when
  // a Keychain-gated vault would prompt twice, and still wasteful for
  // the AsyncStorage-backed test vault. Sharing the in-flight promise
  // collapses them to one round-trip. Same for derived keys: parallel
  // `getDerivedKey('foo')` calls collapse to one poseidon hash per
  // domain.
  private inFlightMSK: Promise<Fr | undefined> | undefined
  private inFlightDerivedKeys: Map<string, Promise<Uint8Array>> = new Map()

  constructor(
    private storage: IStorageAdapter,
    private vault: MasterKeyVault,
  ) {}

  /**
   * Acquire the process-wide singleton. The first call binds the storage
   * adapter and the master-key vault; subsequent calls ignore both args
   * and return the same instance (matches the `MobileAlphaAuthService.get`
   * pattern).
   */
  static get(storage: IStorageAdapter, vault: MasterKeyVault): TestAlphaAuthService {
    if (!TestAlphaAuthService.instance) {
      TestAlphaAuthService.instance = new TestAlphaAuthService(storage, vault)
    }
    return TestAlphaAuthService.instance
  }

  async getAuthProvider(): Promise<AlphaAuthProvider | undefined> {
    if (this.cachedProvider) return this.cachedProvider
    const k256KeyHex = await this.storage.getItem(TEST_K256_KEY)
    if (!k256KeyHex) return undefined
    this.cachedProvider = new EcdsaK256AlphaAuthProvider(Buffer.from(k256KeyHex, "hex"))
    return this.cachedProvider
  }

  async getSecretKey(): Promise<Fr | undefined> {
    if (this.cachedMSK) return Fr.fromBuffer(Buffer.from(this.cachedMSK))
    if (this.inFlightMSK) return this.inFlightMSK

    // Promise.resolve().then(...) defers the body to a microtask so
    // (a) a synchronous throw inside the body can't `finally` ahead of
    // the outer slot assignment and leave a stale resolved promise
    // stuck in `inFlightMSK`, and (b) the cache install + slot cleanup
    // can identity-guard against `clear()` racing us. If `clear()`
    // runs after we install the slot but before the load resolves, it
    // nulls `inFlightMSK`; we then refuse to write `cachedMSK` (so the
    // explicit logout stays effective) and leave the slot alone.
    const promise = Promise.resolve().then(async (): Promise<Fr | undefined> => {
      try {
        const mskHex = await this.vault.load()
        if (!mskHex) {
          // Boot-path partial-state detection: if K256 is present in
          // storage but the vault has no MSK, the install is in the
          // upgrade-without-Reset state (old test build wrote MSK to the
          // Keychain-backed vault; new build reads from a different
          // backing store). Throw the same character-identical error
          // string `recoverPasskey` produces so any UI / log handler
          // that already routes on it keeps working without changes.
          // `recoverPasskey` is rarely on the cold-boot path; this
          // branch makes the diagnostic deterministic regardless of
          // which entry point hits TestAlphaAuthService first.
          const k256KeyHex = await this.storage.getItem(TEST_K256_KEY)
          if (k256KeyHex) {
            throw new Error(
              "TestAccountStateMismatch: K256 present but MSK missing — Reset App and re-onboard",
            )
          }
          return undefined
        }
        const fr = Fr.fromHexString(mskHex)
        if (this.inFlightMSK !== promise) return fr
        // Drop stale derivations before installing the new MSK so we never
        // serve a derivation rooted in a previous key.
        this.cachedDerivedKeys.clear()
        this.cachedMSK = new Uint8Array(fr.toBuffer())
        return fr
      } finally {
        if (this.inFlightMSK === promise) this.inFlightMSK = undefined
      }
    })
    this.inFlightMSK = promise
    return promise
  }

  /**
   * Derive a 32-byte symmetric key bound to the MSK and a domain string.
   * Mirrors `MobileAlphaAuthService.getDerivedKey` — the result is cached
   * for the process lifetime alongside the MSK and cleared together.
   */
  async getDerivedKey(domain: string): Promise<Uint8Array> {
    // Validate before any vault access so an unknown domain rejects without a
    // vault read. The actual derivation is delegated to `deriveKeyFromSecret`.
    if (DOMAIN_SEPARATORS[domain] === undefined) {
      throw new Error(`Unknown derived-key domain: ${domain}`)
    }

    const hit = this.cachedDerivedKeys.get(domain)
    if (hit) return hit

    const inFlight = this.inFlightDerivedKeys.get(domain)
    if (inFlight) return inFlight

    // The in-flight slot must be installed SYNCHRONOUSLY (before any await)
    // so a racing `clear()` can fence this call. The body also has to
    // identity-check the slot BEFORE awaiting `getSecretKey()` — otherwise
    // a stale derived body that started post-clear would call into
    // `getSecretKey`, which would install a fresh MSK slot, load from the
    // vault, and re-cache `cachedMSK` (resurrecting MSK state after logout
    // even though the derived cache itself bails later).
    const promise = Promise.resolve().then(async () => {
      try {
        if (this.inFlightDerivedKeys.get(domain) !== promise) {
          throw new Error("Master secret not available; cannot derive key")
        }
        const fr = await this.getSecretKey()
        if (!fr) {
          throw new Error("Master secret not available; cannot derive key")
        }
        const derived = await deriveKeyFromSecret(fr, domain)
        if (this.inFlightDerivedKeys.get(domain) !== promise) return derived
        this.cachedDerivedKeys.set(domain, derived)
        return derived
      } finally {
        if (this.inFlightDerivedKeys.get(domain) === promise) {
          this.inFlightDerivedKeys.delete(domain)
        }
      }
    })
    this.inFlightDerivedKeys.set(domain, promise)
    return promise
  }

  async createPasskey(
    _accountName: string,
    updateStatus?: (status: string) => void,
  ): Promise<{
    authProvider: AlphaAuthProvider
    credentialId: string
    pubkey: string
    secretKey: Fr
  }> {
    updateStatus?.("Generating test key...")

    // Reuse the vault MSK when present (signing-key-rotation parity with the
    // production service: the MSK must never change for an existing account).
    // Otherwise mint a random MSK — TEST-ONLY: the production WebAuthn
    // service derives the MSK from the passkey's PRF output, but this class
    // has no credential to derive from.
    let secretKey = await this.getSecretKey()
    if (!secretKey) {
      const mskBytes = new Uint8Array(32)
      globalThis.crypto.getRandomValues(mskBytes)
      secretKey = Fr.fromBufferReduce(Buffer.from(mskBytes))
      // Deliberately NOT vaulted here — commitSecret is the only MSK
      // persistence point. Mirroring MobileAlphaAuthService means a caller that
      // forgets commitSecret fails in test too, instead of masking the bug.
    }

    // Generate random 32-byte K256 private key
    const k256Bytes = new Uint8Array(32)
    globalThis.crypto.getRandomValues(k256Bytes)
    const k256Key = Buffer.from(k256Bytes)

    // K256 (the signing credential) is written now — the analog of minting the
    // passkey on device. The MSK and provider cache are deferred to commitSecret.
    await this.storage.setItem(TEST_K256_KEY, k256Key.toString("hex"))

    const authProvider = new EcdsaK256AlphaAuthProvider(k256Key)
    const [pubX, pubY] = await authProvider.getPubkeys()
    const pubkey = Buffer.concat([pubX, pubY]).toString("hex")

    return { authProvider, credentialId: "test-ecdsa-k256", pubkey, secretKey }
  }

  /** Test mode has no iCloud-synced identity map; nothing to record. */
  async recordRecoveryMetadata(_meta: RecoveryMetadata): Promise<void> {}

  /** Persist the MSK to the vault and seed the caches (test-mode commit point). */
  async commitSecret({ secretKey, authProvider }: CommitSecretInput): Promise<void> {
    await this.vault.store(secretKey.toString())
    this.cachedDerivedKeys.clear()
    this.cachedMSK = new Uint8Array(secretKey.toBuffer())
    this.cachedProvider = authProvider
  }

  async recoverPasskey(): Promise<RecoverPasskeyResult> {
    // F1 (Codex Stage 4 MUST-FIX): validate raw storage + vault presence
    // BEFORE constructing any AlphaAuthProvider. Calling getAuthProvider()
    // first would cache an EcdsaK256AlphaAuthProvider on `this`; if the
    // partial-state mismatch then fires, the service is left with a
    // working signer for an account in invalid state — a later
    // getAuthProvider() call would observe partial auth without re-reading
    // storage. Reading raw values here keeps cachedProvider untouched
    // until both sides are confirmed present.
    const k256KeyHex = await this.storage.getItem(TEST_K256_KEY)
    const mskHex = await this.vault.load()

    if (!k256KeyHex && !mskHex) {
      throw new Error("No test account found in storage")
    }
    // Partial-state recovery: K256 in storage but vault MSK missing
    // happens when a tester upgrades from a pre-vault build without
    // wiping AsyncStorage. Surface a deterministic re-onboard error so
    // the UI can route to Reset App rather than silently misbehaving.
    if (k256KeyHex && !mskHex) {
      throw new Error(
        "TestAccountStateMismatch: K256 present but MSK missing — Reset App and re-onboard",
      )
    }
    if (!k256KeyHex || !mskHex) {
      // Inverse partial state (MSK in vault but K256 missing from storage)
      // is degenerate — onboarding writes both atomically — but cover it
      // by falling through to the original generic error.
      throw new Error("No test account found in storage")
    }

    // Both sides present — safe to build + cache the provider now.
    const authProvider = new EcdsaK256AlphaAuthProvider(Buffer.from(k256KeyHex, "hex"))
    this.cachedProvider = authProvider
    const secretKey = Fr.fromHexString(mskHex)
    const [pubX, pubY] = await authProvider.getPubkeys()
    const pubkey = Buffer.concat([pubX, pubY]).toString("hex")
    // candidateSource "test": a single minted MSK with no provider ambiguity —
    // the orchestrator commits it directly, no address check (there is no
    // synced address to verify against in test mode).
    return {
      authProvider,
      credentialId: "test-ecdsa-k256",
      pubkey,
      candidates: { first: secretKey },
      preferredSlot: "first",
      hasPersistedSlot: true,
      candidateSource: "test",
      expectedAddress: undefined,
    }
  }

  /**
   * Explicit cache flush. Call from logout / sign-out flows. Drops the
   * cached MSK, derived keys, in-flight promises, and the cached
   * AlphaAuthProvider — the next consumer pays a fresh vault load.
   */
  clear(): void {
    this.cachedProvider = undefined
    this.cachedMSK = undefined
    this.cachedDerivedKeys.clear()
    this.inFlightMSK = undefined
    this.inFlightDerivedKeys.clear()
  }
}
