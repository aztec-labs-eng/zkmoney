import { Fr } from "@aztec/aztec.js/fields"
import {
  AlphaAuthService,
  AlphaAuthProvider,
  WebAuthnAlphaAuthProvider,
  WebAuthnSignResult,
} from "@obsidion/sdk"
import { AccountStorage, DOMAIN_SEPARATORS, deriveKeyFromSecret } from "@obsidion/front-core"
import { SecureKeys } from "@obsidion/react-native-keys"
import { PasskeyAPIMobile } from "./PasskeyAPIMobile"

/**
 * Mobile (iOS) implementation of AlphaAuthService.
 *
 * - Passkey operations via react-native-passkey (PasskeyAPIMobile)
 * - MSK stored in iOS Keychain via SecureKeys
 * - Credential metadata (credentialId, pubkey) in AccountStorage
 *
 * Singleton: boot ordering was previously circular — `PXEInitializer`
 * waited for the auth service from `useAuthenticator`, but
 * `useAuthenticator` only constructs it once `obsidionWallet` exists,
 * and `obsidionWallet` is only set after `initializePXE` resolves.
 * Exposing a single `MobileAlphaAuthService.get()` accessor lets both
 * call sites share the same instance (and the same MSK cache) without
 * coupling their construction order.
 *
 * MSK cache lifetime: process-lifetime, dropped only on explicit
 * `clear()` (logout / sign-out) or process death. We deliberately do
 * NOT invalidate on AppState transitions — iOS fires `'background'`
 * for routine events (Control Center, multitask peek, push banners,
 * the system pause during long native ops) and each invalidation
 * forces the next consumer through a Keychain biometric prompt on
 * device. Production wallets (Rainbow, Coinbase, Argent) hold the
 * unlocked key for the full process lifetime; iOS data-protection
 * encryption already handles the at-rest concern when the device
 * is locked.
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

  // Process-lifetime MSK + derived-key cache. See class doc.
  private cachedMSK: Uint8Array | undefined
  private cachedDerivedKeys: Map<string, Uint8Array> = new Map()

  // In-flight de-duplication. Two parallel consumers racing the cold
  // cache would otherwise issue two `loadMasterSecret()` calls — and
  // on a real device that's two biometric prompts. Sharing the
  // in-flight promise collapses them to one round-trip + one prompt.
  // Same shape for derived keys: parallel `getDerivedKey('foo')` calls
  // collapse to one poseidon hash per domain.
  private inFlightMSK: Promise<Fr | undefined> | undefined
  private inFlightDerivedKeys: Map<string, Promise<Uint8Array>> = new Map()

  // Bumped on every clear(). Awaited cache writes capture the pre-await
  // value and abort the write if the counter advanced (i.e., a logout
  // fired during the await). Mirrors the identity-guard pattern in
  // getSecretKey, adapted for writes rather than loads.
  private clearGeneration = 0

  // Constant-time byte comparison for the cached-MSK match in createPasskey.
  // RN has no Node `crypto.timingSafeEqual`; XOR-fold runs in fixed time
  // relative to input length. Used only for ~32-byte keys.
  private static bytesEqualConstantTime(a: Uint8Array, b: Uint8Array): boolean {
    if (a.length !== b.length) return false
    let diff = 0
    for (let i = 0; i < a.length; i++) {
      diff |= a[i] ^ b[i]
    }
    return diff === 0
  }

  // Caller invariant: do NOT call createPasskey while getSecretKey is in
  // flight. The two are meant to run serially. Production callers
  // (useAccount.createAccount, useAccount.recoverSigningKey) honor this:
  // `await authService.getSecretKey()` is fully settled before
  // `authService.createPasskey(...)` is invoked. If a future caller violates
  // this invariant, add `await this.inFlightMSK` at the top of
  // createPasskey before inspecting cachedMSK.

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
    if (this.cachedMSK) return Fr.fromBuffer(Buffer.from(this.cachedMSK))
    if (this.inFlightMSK) return this.inFlightMSK

    // Promise.resolve().then(...) defers the body to a microtask. That
    // matters in two ways:
    //   - The outer `this.inFlightMSK = promise` assignment runs first,
    //     so a synchronous throw inside the body can't `finally` ahead
    //     of the assignment and leave a stale resolved promise stuck
    //     in the slot.
    //   - The cache install + slot cleanup can identity-guard against
    //     `clear()` racing us. If `clear()` runs after we install the
    //     in-flight slot but before the load resolves, it nulls
    //     `inFlightMSK`. We then refuse to write `cachedMSK` (so logout
    //     stays effective) and leave the slot alone (clear already
    //     cleared it).
    const promise = Promise.resolve().then(async (): Promise<Fr | undefined> => {
      try {
        const hex = await SecureKeys.loadMasterSecret()
        if (!hex) return undefined
        const fr = Fr.fromString(hex)
        if (this.inFlightMSK !== promise) return fr
        // Drop stale derivations before installing the new MSK so we never
        // serve a derivation rooted in a previous key.
        this.cachedDerivedKeys.clear()
        this.cachedMSK = new Uint8Array(fr.toBuffer())
        return fr
      } catch {
        return undefined
      } finally {
        if (this.inFlightMSK === promise) this.inFlightMSK = undefined
      }
    })
    this.inFlightMSK = promise
    return promise
  }

  /**
   * Return a domain-separated key derived from the cached MSK.
   *
   * Derivation: `poseidon2HashWithSeparator([msk], DOMAIN_SEPARATORS[domain])`
   * (matches the same `poseidon2_hash_with_separator` shape used elsewhere in
   * the wallet — e.g. `push_tx_nullifier_if_cancellable`).
   *
   * Cached for the process lifetime alongside the MSK.
   */
  async getDerivedKey(domain: string): Promise<Uint8Array> {
    // Validate before any vault access so an unknown domain rejects without a
    // (biometric) Keychain read. The actual derivation is delegated to the
    // shared `deriveKeyFromSecret` below.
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
    // `getSecretKey`, which would install a fresh MSK slot, load from
    // Keychain, and re-cache `cachedMSK` (resurrecting MSK state after
    // logout even though the derived cache itself bails later).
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
    secretKey: string,
    accountName: string,
    updateStatus?: (status: string) => void,
  ): Promise<{
    authProvider: AlphaAuthProvider
    credentialId: string
    pubkey: string
  }> {
    const generation = this.clearGeneration
    const incomingBytes = new Uint8Array(Fr.fromString(secretKey).toBuffer())
    let wroteMasterSecret = false

    if (this.cachedMSK) {
      // MSK already cached. Either same key (silent no-op) or wrong key (throw).
      if (!MobileAlphaAuthService.bytesEqualConstantTime(this.cachedMSK, incomingBytes)) {
        throw new Error("createPasskey called with a different MSK than the one cached")
      }
      // Same key — skip the store (avoids SecItemDelete+failed-SecItemAdd
      // atomicity gap) and skip the seed (cachedMSK already matches).
    } else {
      // Cold cache. Write to Keychain. DO NOT seed cachedMSK yet — defer
      // until after passkey creation succeeds so a failure rolls back cleanly.
      updateStatus?.("Securing your master key...")
      await SecureKeys.storeMasterSecret(secretKey)
      wroteMasterSecret = true
    }

    updateStatus?.("Creating passkey...")
    let credential
    try {
      credential = await this.passkeyAPI.createNewWebauthnCredential(secretKey, accountName)
    } catch (err) {
      // Roll back only if WE wrote the Keychain item. Use the explicit
      // boolean — a concurrent clear() during the await above can null
      // cachedMSK and would falsely make us think we wrote when we didn't.
      if (wroteMasterSecret) {
        await SecureKeys.deleteMasterSecret().catch(() => {})
      }
      throw err
    }

    const pubkeyBuf: Buffer = credential.pubkey as Buffer
    const signFn = this.createSignFn(credential.credentialId)
    const authProvider = new WebAuthnAlphaAuthProvider(
      pubkeyBuf.subarray(0, 32),
      pubkeyBuf.subarray(32, 64),
      signFn,
    )

    // Seed cache only after the full flow succeeded. Generation guard
    // protects against a logout that fired during one of the awaits.
    if (this.clearGeneration === generation) {
      if (!this.cachedMSK) {
        this.cachedMSK = incomingBytes
        this.cachedDerivedKeys.clear()
      }
      this.cachedProvider = authProvider
    }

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

    const secretKey = await this.getSecretKey()
    if (!secretKey) throw new Error("Master secret key not found in keychain")

    return {
      authProvider,
      secretKey,
      credentialId: credential.id,
      pubkey: pubkeyBuf.toString("hex"),
    }
  }

  /**
   * Explicit cache flush. Call from logout / sign-out flows. Drops the
   * cached MSK, derived keys, in-flight promises, and the cached
   * AlphaAuthProvider — the next consumer pays a fresh Keychain read
   * (and on device, a biometric prompt).
   */
  clear(): void {
    this.cachedProvider = undefined
    this.cachedMSK = undefined
    this.cachedDerivedKeys.clear()
    this.inFlightMSK = undefined
    this.inFlightDerivedKeys.clear()
    this.clearGeneration++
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
