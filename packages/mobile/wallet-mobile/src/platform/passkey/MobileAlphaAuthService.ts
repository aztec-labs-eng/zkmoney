import { Fr } from "@aztec/aztec.js/fields"
import { poseidon2HashWithSeparator } from "@aztec/foundation/crypto/poseidon"
import {
  AlphaAuthService,
  AlphaAuthProvider,
  WebAuthnAlphaAuthProvider,
  WebAuthnSignResult,
} from "@obsidion/sdk"
import { AccountStorage } from "@obsidion/front-core"
import { SecureKeys } from "@obsidion/react-native-keys"
import { AppState, NativeEventSubscription } from "react-native"
import { PasskeyAPIMobile } from "./PasskeyAPIMobile"

/**
 * Session-cache TTL for the unlocked MSK and any keys derived from it.
 *
 * 5 minutes is long enough to bridge a Cancel-then-SpeedUp-on-different-row
 * sequence in a single user-visible burst, short enough to limit the window
 * during which the unlocked key sits in JS memory.
 */
const CACHE_TTL_MS = 5 * 60 * 1000

/**
 * Domain → poseidon2 separator mapping.
 *
 * Each entry is a 32-bit selector used as the domain-separator argument to
 * `poseidon2HashWithSeparator([msk], separator)`. Add a new entry here when a
 * new derived-key domain is introduced (e.g. U6 wires `'pending-store'`).
 *
 * The numbers are derived once and frozen — changing one rotates every
 * derived key bound to that domain.
 */
const DOMAIN_SEPARATORS: Readonly<Record<string, number>> = {
  // 4-byte selector for pending-tx-store encryption key derivation (U6).
  // Stable, cryptographically-irrelevant value; only needs to be unique.
  "pending-store": 0x70535443, // ASCII "pSTC"
}

/**
 * Mobile (iOS) implementation of AlphaAuthService.
 *
 * - Passkey operations via react-native-passkey (PasskeyAPIMobile)
 * - MSK stored in iOS Keychain via SecureKeys
 * - Credential metadata (credentialId, pubkey) in AccountStorage
 *
 * Singleton (FIX-CRIT1 from cancel-tx review round-2): boot ordering
 * was previously circular — `PXEInitializer` waited for the auth
 * service from `useAuthenticator`, but `useAuthenticator` only
 * constructs it once `obsidionWallet` exists, and `obsidionWallet`
 * is only set after `initializePXE` resolves. Exposing a single
 * `MobileAlphaAuthService.get()` accessor lets both call sites
 * share the same instance (and the same MSK cache) without
 * coupling their construction order.
 */
export class MobileAlphaAuthService implements AlphaAuthService {
  private static instance: MobileAlphaAuthService | undefined

  /**
   * Acquire the process-wide singleton. Pure construction — does NOT
   * touch the keychain. Safe to call eagerly during boot.
   */
  static get(): MobileAlphaAuthService {
    if (!MobileAlphaAuthService.instance) {
      MobileAlphaAuthService.instance = new MobileAlphaAuthService()
    }
    return MobileAlphaAuthService.instance
  }

  private cachedProvider: AlphaAuthProvider | undefined
  private passkeyAPI = new PasskeyAPIMobile()

  // Session-scoped MSK cache. Single owner of the unlocked MSK on mobile.
  // In-memory only — never persisted, never crosses the SDK boundary.
  // Cleared on TTL expiry and on AppState 'background' / 'inactive'.
  private cachedMSK: { value: Uint8Array; loadedAt: number } | undefined

  // Session-scoped derived-key cache, keyed by domain string. Cleared whenever
  // cachedMSK is cleared so we never serve a derivation rooted in a stale key.
  private cachedDerivedKeys: Map<string, Uint8Array> = new Map()

  // AppState subscription. Lazily registered the first time a key is cached
  // so that consumers who never call `getSecretKey` / `getDerivedKey` (e.g.
  // pre-onboarding screens) don't pay the listener cost.
  private appStateSubscription: NativeEventSubscription | undefined

  async getAuthProvider(): Promise<AlphaAuthProvider | undefined> {
    if (this.cachedProvider) return this.cachedProvider

    const webauthnData = await AccountStorage.get().getWebAuthnDataForCurrentAccount()
    if (!webauthnData) return undefined

    const pubkey = Buffer.from(webauthnData.pubkey, "hex")
    const signFn = this.createSignFn(webauthnData.credentialId)
    this.cachedProvider = new WebAuthnAlphaAuthProvider(
      pubkey.subarray(0, 32),
      pubkey.subarray(32, 64),
      signFn,
    )
    return this.cachedProvider
  }

  async getSecretKey(): Promise<Fr | undefined> {
    const cached = this.readCachedMSK()
    if (cached) return Fr.fromBuffer(Buffer.from(cached))

    try {
      const hex = await SecureKeys.loadMasterSecret()
      if (!hex) return undefined
      const fr = Fr.fromString(hex)
      this.storeCachedMSK(new Uint8Array(fr.toBuffer()))
      return fr
    } catch {
      return undefined
    }
  }

  /**
   * Return a domain-separated key derived from the cached MSK.
   *
   * Derivation: `poseidon2HashWithSeparator([msk], DOMAIN_SEPARATORS[domain])`
   * (matches the same `poseidon2_hash_with_separator` shape used elsewhere in
   * the wallet — e.g. `push_tx_nullifier_if_cancellable`).
   *
   * The result is cached for the same TTL as the MSK and cleared together.
   */
  async getDerivedKey(domain: string): Promise<Uint8Array> {
    const separator = DOMAIN_SEPARATORS[domain]
    if (separator === undefined) {
      throw new Error(`Unknown derived-key domain: ${domain}`)
    }

    // Always touch the MSK first so TTL expiry / background invalidation
    // gets a chance to evict any stale derivation before we serve it.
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

  /**
   * @returns the cached MSK if and only if it is within TTL; undefined otherwise.
   * On TTL expiry this method also evicts the entry (and any derived keys) so
   * the caller's subsequent `loadMasterSecret` round-trip starts from a clean
   * slate.
   */
  private readCachedMSK(): Uint8Array | undefined {
    if (!this.cachedMSK) return undefined
    if (Date.now() - this.cachedMSK.loadedAt < CACHE_TTL_MS) {
      return this.cachedMSK.value
    }
    this.invalidateKeyCaches()
    return undefined
  }

  private storeCachedMSK(value: Uint8Array): void {
    // Drop stale derivations before installing the new MSK so we never serve
    // a derivation rooted in a previous key.
    this.cachedDerivedKeys.clear()
    this.cachedMSK = { value, loadedAt: Date.now() }
    this.ensureAppStateListener()
  }

  private invalidateKeyCaches(): void {
    this.cachedMSK = undefined
    this.cachedDerivedKeys.clear()
  }

  private ensureAppStateListener(): void {
    if (this.appStateSubscription) return
    this.appStateSubscription = AppState.addEventListener("change", (next) => {
      // Match the expected behaviour of biometric-gated keys: backgrounding
      // forces a re-auth on return.
      if (next === "background" || next === "inactive") {
        this.invalidateKeyCaches()
      }
    })
  }

  async createPasskey(
    secretKey: string,
    accountName: string,
    updateStatus?: (status: string) => void,
  ): Promise<{
    authProvider: AlphaAuthProvider
    credentialId: string
    pubkey: string
  }> {
    const mskExists = await SecureKeys.masterSecretExists()
    if (!mskExists) {
      updateStatus?.("Securing your master key...")
      await SecureKeys.storeMasterSecret(secretKey)
    }

    updateStatus?.("Creating passkey...")
    const credential = await this.passkeyAPI.createNewWebauthnCredential(secretKey, accountName)

    const pubkeyBuf: Buffer = credential.pubkey as Buffer
    const signFn = this.createSignFn(credential.credentialId)
    const authProvider = new WebAuthnAlphaAuthProvider(
      pubkeyBuf.subarray(0, 32),
      pubkeyBuf.subarray(32, 64),
      signFn,
    )
    this.cachedProvider = authProvider

    return {
      authProvider,
      credentialId: credential.credentialId,
      pubkey: pubkeyBuf.toString("hex"),
    }
  }

  async recoverPasskey(): Promise<{
    authProvider: AlphaAuthProvider
    secretKey: Fr
    credentialId: string
    pubkey: string
  }> {
    const credential = await this.passkeyAPI.recoverWebauthnCredential()
    const pubHex = credential.publicKey.startsWith("0x")
      ? credential.publicKey.slice(2)
      : credential.publicKey
    const pubkeyBuf = Buffer.from(pubHex, "hex")

    const signFn = this.createSignFn(credential.id)
    const authProvider = new WebAuthnAlphaAuthProvider(
      pubkeyBuf.subarray(0, 32),
      pubkeyBuf.subarray(32, 64),
      signFn,
    )
    this.cachedProvider = authProvider

    const hex = await SecureKeys.loadMasterSecret()
    if (!hex) throw new Error("Master secret key not found in keychain")

    return {
      authProvider,
      secretKey: Fr.fromString(hex),
      credentialId: credential.id,
      pubkey: pubkeyBuf.toString("hex"),
    }
  }

  clear(): void {
    this.cachedProvider = undefined
    this.invalidateKeyCaches()
    this.appStateSubscription?.remove()
    this.appStateSubscription = undefined
  }

  /**
   * Adapt PasskeyAPIMobile.sign() to the WebAuthnSignResult shape
   * expected by WebAuthnAlphaAuthProvider.
   *
   * PasskeyAPIMobile returns hex strings; the alpha provider needs raw bytes.
   */
  private createSignFn(credentialId: string): (challenge: Buffer) => Promise<WebAuthnSignResult> {
    return async (challenge: Buffer): Promise<WebAuthnSignResult> => {
      const challengeHex = "0x" + Buffer.from(challenge).toString("hex")
      const result = await this.passkeyAPI.sign(challengeHex, credentialId)

      const stripHex = (s: string) => (s.startsWith("0x") ? s.slice(2) : s)

      const signature = new Uint8Array(Buffer.from(stripHex(result.signature), "hex"))
      const authenticatorData = new Uint8Array(
        Buffer.from(stripHex(result.webauthn.authenticatorData), "hex"),
      )
      const clientDataJSON = new TextEncoder().encode(result.webauthn.clientDataJSON)

      return { signature, authenticatorData, clientDataJSON }
    }
  }
}
