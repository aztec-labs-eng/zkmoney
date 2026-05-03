import { Fr } from "@aztec/aztec.js/fields"
import { poseidon2HashWithSeparator } from "@aztec/foundation/crypto/poseidon"
import {
  AlphaAuthProvider,
  AlphaAuthService,
  EcdsaK256AlphaAuthProvider,
} from "@obsidion/sdk"
import type { IStorageAdapter } from "../storages/adapter"
import { DOMAIN_SEPARATORS } from "../storages/derived-key-domains"
import type { MasterKeyVault } from "./MasterKeyVault"

const TEST_K256_KEY = "test_k256_private_key"

/**
 * Same TTL window used by `MobileAlphaAuthService` — strikes a balance
 * between not re-prompting biometrics on every storage write and
 * re-authenticating after a meaningful idle gap. On simulator
 * `loadMasterSecret` is sub-millisecond and biometric-free anyway.
 */
const CACHE_TTL_MS = 5 * 60 * 1000

/**
 * Test-only auth service that uses ECDSA K256 signing instead of WebAuthn/passkeys.
 * No biometric prompts on simulator — K256 signing key stays in plain
 * AsyncStorage; the MSK lives behind the injected `MasterKeyVault` (on
 * mobile, the vault wraps `SecureKeys` / iOS Keychain so the test path
 * matches production for everything except the auth provider).
 *
 * Use with EXPO_PUBLIC_IS_TEST_ACCOUNT=true for E2E testing with Maestro.
 *
 * Singleton accessor: boot ordering was previously circular —
 * `PXEInitializer` waited for the auth service, but `useAuthenticator`
 * only constructs it once `obsidionWallet` exists, and `obsidionWallet`
 * is only set after `initializePXE` resolves. The `get(storage, vault)`
 * accessor lets both call sites share the same instance without
 * coupling their construction order.
 */
export class TestAlphaAuthService implements AlphaAuthService {
  private static instance: TestAlphaAuthService | undefined
  private cachedProvider: AlphaAuthProvider | undefined

  // Session-scoped cache for the MSK + per-domain derived keys. Without
  // this every encrypted-storage write (and every cancel/speedup-prove
  // call) round-trips to `vault.load()` → SecureKeys → SecItemCopyMatching,
  // which on a physical device shows a FaceID prompt on each call. Mirrors
  // the cache shape `MobileAlphaAuthService` already uses for production.
  private cachedMSK: { value: Fr; loadedAt: number } | undefined
  private cachedDerivedKeys: Map<string, Uint8Array> = new Map()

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
    const cached = this.readCachedMSK()
    if (cached) return cached

    const mskHex = await this.vault.load()
    if (!mskHex) return undefined
    const fr = Fr.fromHexString(mskHex)
    this.storeCachedMSK(fr)
    return fr
  }

  /**
   * Derive a 32-byte symmetric key bound to the MSK and a domain string.
   * Mirrors `MobileAlphaAuthService.getDerivedKey` — the result is cached
   * for `CACHE_TTL_MS` and cleared together with the MSK so we never
   * serve a derivation rooted in a stale key.
   */
  async getDerivedKey(domain: string): Promise<Uint8Array> {
    const separator = DOMAIN_SEPARATORS[domain]
    if (separator === undefined) {
      throw new Error(`Unknown derived-key domain: ${domain}`)
    }
    // Touch the MSK first so a TTL expiry evicts stale derivations before
    // we serve them.
    const fr = await this.getSecretKey()
    if (!fr) {
      throw new Error("Master secret not available; cannot derive key")
    }
    const hit = this.cachedDerivedKeys.get(domain)
    if (hit) return hit
    const derivedFr = await poseidon2HashWithSeparator([fr], separator)
    const derived = new Uint8Array(derivedFr.toBuffer())
    this.cachedDerivedKeys.set(domain, derived)
    return derived
  }

  private readCachedMSK(): Fr | undefined {
    if (!this.cachedMSK) return undefined
    if (Date.now() - this.cachedMSK.loadedAt < CACHE_TTL_MS) {
      return this.cachedMSK.value
    }
    this.invalidateKeyCaches()
    return undefined
  }

  private storeCachedMSK(value: Fr): void {
    // Drop stale derivations before installing the new MSK so we never
    // serve a derivation rooted in a previous key.
    this.cachedDerivedKeys.clear()
    this.cachedMSK = { value, loadedAt: Date.now() }
  }

  private invalidateKeyCaches(): void {
    this.cachedMSK = undefined
    this.cachedDerivedKeys.clear()
  }

  async createPasskey(
    secretKey: string,
    _accountName: string,
    updateStatus?: (status: string) => void,
  ): Promise<{
    authProvider: AlphaAuthProvider
    credentialId: string
    pubkey: string
  }> {
    updateStatus?.("Generating test key...")

    // Generate random 32-byte K256 private key
    const k256Bytes = new Uint8Array(32)
    globalThis.crypto.getRandomValues(k256Bytes)
    const k256Key = Buffer.from(k256Bytes)

    // K256 stays in plain AsyncStorage; MSK goes through the injected vault.
    await this.storage.setItem(TEST_K256_KEY, k256Key.toString("hex"))
    await this.vault.store(secretKey)

    const authProvider = new EcdsaK256AlphaAuthProvider(k256Key)
    const [pubX, pubY] = await authProvider.getPubkeys()
    const pubkey = Buffer.concat([pubX, pubY]).toString("hex")

    this.cachedProvider = authProvider
    return { authProvider, credentialId: "test-ecdsa-k256", pubkey }
  }

  async recoverPasskey(): Promise<{
    authProvider: AlphaAuthProvider
    secretKey: Fr
    credentialId: string
    pubkey: string
  }> {
    // F1 (Codex Stage 4 MUST-FIX): validate raw storage + vault presence
    // BEFORE constructing any AlphaAuthProvider. Calling getAuthProvider()
    // first would cache an EcdsaK256AlphaAuthProvider on `this`; if R10's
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
    // R10 partial-state recovery: K256 in storage but vault MSK missing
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
    return { authProvider, secretKey, credentialId: "test-ecdsa-k256", pubkey }
  }

  clear(): void {
    this.cachedProvider = undefined
    this.invalidateKeyCaches()
  }
}
