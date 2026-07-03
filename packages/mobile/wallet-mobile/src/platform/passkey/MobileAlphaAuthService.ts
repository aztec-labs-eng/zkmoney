import { Fr } from "@aztec/aztec.js/fields"
import {
  AlphaAuthService,
  AlphaAuthProvider,
  WebAuthnAlphaAuthProvider,
  WebAuthnSignResult,
  RecoverPasskeyResult,
  RecoveryMetadata,
  CommitSecretInput,
} from "@obsidion/sdk"
import { AccountStorage, DOMAIN_SEPARATORS, deriveKeyFromSecret } from "@obsidion/front-core"
import { provingProgress } from "@obsidion/proving-progress"
import { SecureKeys } from "@obsidion/react-native-keys"
import { PasskeyAPIMobile, type GetDispatchMode } from "./PasskeyAPIMobile"
import { PasskeyIdentityMapStore, type PasskeyIdentityEntry } from "./PasskeyIdentityMapStore"
import { deriveMskFromPrfOutput, type PrfSlot } from "./mskPrf"
import { PasskeyCreateError } from "./passkeyCreateError"

/**
 * Mobile (iOS) implementation of AlphaAuthService.
 *
 * - Passkey operations via react-native-passkey (PasskeyAPIMobile)
 * - MSK derived from the passkey's WebAuthn PRF output (fixed salt — see
 *   mskPrf.ts); the iOS Keychain slot (SecureKeys) only caches the derived
 *   value locally and is reseeded from the PRF on every login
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

  // Caller invariant: do NOT call createPasskey while getSecretKey is in
  // flight. The two are meant to run serially. This matters doubly now that
  // rotation is detected via the cached MSK: a rotation caller
  // (useAccount.recoverSigningKey) MUST have a settled, successful
  // `await authService.getSecretKey()` before invoking createPasskey —
  // a cold cache is treated as a fresh account and mints a new PRF-derived
  // MSK. If a future caller violates this invariant, add
  // `await this.inFlightMSK` at the top of createPasskey before inspecting
  // cachedMSK.

  async getAuthProvider(): Promise<AlphaAuthProvider | undefined> {
    if (this.cachedProvider) return this.cachedProvider

    const webauthnData = await AccountStorage.get().getWebAuthnDataForCurrentAccount()
    if (!webauthnData) return undefined

    const pubkey = Buffer.from(webauthnData.pubkey, "hex")
    const signFn = this.createSignFn(webauthnData.credentialId, webauthnData.authenticatorType)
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
    accountName: string,
    updateStatus?: (status: string) => void,
    opts?: { mode?: "combined" | "platform" | "security-key" },
  ): Promise<{
    authProvider: AlphaAuthProvider
    credentialId: string
    pubkey: string
    secretKey: Fr
    prfSlot?: PrfSlot
    prfAaguid?: string
    authenticatorType?: "platform" | "security-key"
  }> {
    // Snapshot before any await: rotation (recoverSigningKey) re-keys the
    // signing credential of the EXISTING account, so the MSK must not change
    // and the new credential's PRF output is ignored. Rotation callers warm
    // the cache first (see the caller-invariant note above) — a cold cache
    // always means a fresh account.
    const existingMSK = this.cachedMSK
    // INPUT dispatch mode (which authenticator to offer): "combined" presents both
    // on iOS 26.4+ ("Let's go"), "security-key" forces the YubiKey (fallback
    // button), "platform" forces iCloud/etc. The OUTPUT authenticator type is read
    // back from the credential below, never from this input.
    const mode = opts?.mode ?? "platform"

    updateStatus?.("Creating passkey...")
    // Rotation (existingMSK warm) reuses the MSK and ignores the new
    // credential's PRF, so it is exempt from the iOS-18 platform-PRF floor; a
    // fresh root create requires PRF and is gated before the passkey is minted.
    // (Rotation is platform-only; a security-key root always requires PRF and is
    // gated at the iOS 26.4 floor inside createNewWebauthnCredential.)
    const credential = await this.passkeyAPI.createNewWebauthnCredential(accountName, {
      mode,
      requirePlatformPrf: !existingMSK,
    })

    // The authenticator type is what the ceremony actually PRODUCED (detected from
    // the credential class), not the requested mode.
    const authenticatorType = credential.authenticatorType

    let effectiveSecret: Fr
    if (existingMSK) {
      // Rotation: keep the existing MSK; the new credential only replaces the
      // signer. Its PRF output (and slot) are intentionally ignored.
      effectiveSecret = Fr.fromBuffer(Buffer.from(existingMSK))
    } else {
      // Fresh account: the MSK IS the credential's PRF output for the chosen
      // slot (reduced into the field) — never a locally minted random — so it
      // can always be regenerated from the passkey itself at login. No PRF, no
      // account.
      if (!credential.prfOutput) {
        // The provider was ALREADY accepted (createNewWebauthnCredential ran the
        // slot decision / acceptance gate), so this is a retryable no-PRF, not a
        // provider-switch — typed so the onboarding catch shows retry copy.
        throw new PasskeyCreateError("no-prf", {
          aaguid: credential.prfAaguid,
          credentialId: credential.credentialId,
        })
      }
      effectiveSecret = deriveMskFromPrfOutput(credential.prfOutput)
    }

    const pubkeyBuf: Buffer = credential.pubkey as Buffer
    const signFn = this.createSignFn(credential.credentialId, authenticatorType)
    const authProvider = new WebAuthnAlphaAuthProvider(
      pubkeyBuf.subarray(0, 32),
      pubkeyBuf.subarray(32, 64),
      signFn,
    )

    // Deliberately does NOT persist the MSK or seed caches here. The caller
    // records the recovery metadata (REQUIRED) and then calls commitSecret once
    // the account address is known — see the AlphaAuthService contract. An
    // orphaned passkey (caller aborts before commit) is recoverable by logging
    // in; an account committed without a recovery record is not.
    return {
      authProvider,
      credentialId: credential.credentialId,
      pubkey: pubkeyBuf.toString("hex"),
      secretKey: effectiveSecret,
      prfSlot: credential.prfSlot,
      prfAaguid: credential.prfAaguid,
      authenticatorType,
    }
  }

  /**
   * Persist the recovery breadcrumb in the iCloud-synced identity map. REQUIRED
   * at create (NOT swallowed) — a failure propagates so the caller aborts
   * onboarding rather than completing an account that has no recovery record
   * (which would be unrecoverable on a fresh device).
   */
  async recordRecoveryMetadata(meta: RecoveryMetadata): Promise<void> {
    await PasskeyIdentityMapStore.get().upsert(meta.credentialId, {
      l2Address: meta.l2Address,
      pubkey: meta.pubkey,
      prfSlot: meta.prfSlot,
      prfAaguid: meta.prfAaguid,
      isMskRoot: meta.isMskRoot,
      authenticatorType: meta.authenticatorType,
    })
  }

  /**
   * Commit a verified MSK: reseed the iOS Keychain and seed the MSK + provider
   * caches. The ONLY place the secret is persisted and caches are mutated. The
   * generation guard drops the write if a logout fired during the Keychain
   * round-trip.
   */
  async commitSecret({ secretKey, authProvider }: CommitSecretInput): Promise<void> {
    const generation = this.clearGeneration
    await SecureKeys.storeMasterSecret(secretKey.toString())
    if (this.clearGeneration === generation) {
      this.cachedDerivedKeys.clear()
      this.cachedMSK = new Uint8Array(secretKey.toBuffer())
      this.cachedProvider = authProvider
    }
  }

  async recoverPasskey(credentialId?: string): Promise<RecoverPasskeyResult> {
    // Recovery splits by whether a credentialId is known:
    //  - PICKER (credentialId present): pre-resolve the authenticator type + the
    //    stored pubkey from the synced entry BEFORE the assertion, so the get is
    //    FORCE-dispatched to the right authenticator with allowCredentials (account
    //    binding + single-prompt login). The dispatch must be chosen up front; the
    //    post-assertion resolved-id lookup (below) is too late.
    //  - DISCOVERY (no credentialId): present a COMBINED sheet and read the type
    //    back from the resolved credential's class. iOS resolves either kind.
    // Best-effort: a missing entry just falls back to two-assertion recovery.
    let expectedPubkey: string | undefined
    let inputEntry: PasskeyIdentityEntry | null = null
    let mode: GetDispatchMode
    if (credentialId) {
      try {
        inputEntry = await PasskeyIdentityMapStore.get().lookup(credentialId)
        expectedPubkey = inputEntry?.pubkey
      } catch {
        // tolerated — recovery works without it
      }
      mode = inputEntry?.authenticatorType ?? "platform"
    } else {
      mode = "combined"
    }

    const credential = await this.passkeyAPI.recoverWebauthnCredential(
      credentialId,
      expectedPubkey,
      mode,
    )
    // The slot/address are read by the RESOLVED credentialId — the input arg is
    // undefined in the discovery flow, and a wrong-slot default there would
    // strand funds.
    const resolvedId = credential.id

    // Tolerant read: a missing/unreadable record yields no expectedAddress, so
    // the caller fails closed at the R10 address check rather than committing a
    // wrong key — never a throw here for a transient map read failure.
    let entry: PasskeyIdentityEntry | null = null
    try {
      entry = await PasskeyIdentityMapStore.get().lookup(resolvedId)
    } catch {
      // tolerated
    }
    // PICKER ANCHOR: when a credentialId was supplied (account-picker), the
    // pre-assertion `inputEntry` (looked up by that credentialId) is the
    // authoritative anchor. The forced allowCredentials dispatch makes resolvedId
    // === credentialId, so the post-assertion lookup should match — but if it
    // transiently fails (the read above tolerates errors) or the id normalizes
    // differently, fall back to inputEntry so a PICKER recovery NEVER loses its
    // expectedAddress and slips into the no-anchor security-key commit. For
    // fresh-discovery (no credentialId) inputEntry is null, so this is just `entry`.
    const anchorEntry = entry ?? inputEntry

    if (anchorEntry?.isMskRoot === false) {
      // A rotated signing credential's PRF does not reproduce the account MSK.
      throw new Error(
        "This passkey was a rotated signing credential, not the wallet's root. " +
          "Recover with the original onboarding passkey.",
      )
    }

    // Class-match guard: when the synced record names an authenticator type AND the
    // ceremony reported one (combined get / forced get), they MUST agree — a mismatch
    // means the wrong key (or a native/class plumbing bug) and must not commit.
    const detected = credential.authenticatorType
    if (anchorEntry?.authenticatorType && detected && detected !== anchorEntry.authenticatorType) {
      throw new Error(
        "Recovered credential class does not match the persisted authenticator type — " +
          "refusing to commit (wrong key?).",
      )
    }
    // Authoritative type: the persisted record (written at create), else the detected
    // class (fresh discovery with no synced entry), else platform. Drives the ongoing
    // signer dispatch and the no-anchor commit guard in useAccount.
    const authenticatorType = anchorEntry?.authenticatorType ?? detected ?? "platform"

    const pubHex = credential.publicKey.startsWith("0x")
      ? credential.publicKey.slice(2)
      : credential.publicKey
    const pubkeyBuf = Buffer.from(pubHex, "hex")

    const signFn = this.createSignFn(resolvedId, authenticatorType)
    const authProvider = new WebAuthnAlphaAuthProvider(
      pubkeyBuf.subarray(0, 32),
      pubkeyBuf.subarray(32, 64),
      signFn,
    )

    // Build BOTH candidate MSKs (an assertion has no AAGUID, so the caller
    // selects by the persisted slot + an address check). A malformed slot is
    // treated as absent — deriveMskFromPrfOutput throws on non-32-byte input.
    const deriveSafe = (out?: Uint8Array): Fr | undefined => {
      if (!out) return undefined
      try {
        return deriveMskFromPrfOutput(out)
      } catch {
        return undefined
      }
    }
    const candidates = {
      first: deriveSafe(credential.prfOutputs?.first),
      second: deriveSafe(credential.prfOutputs?.second),
    }
    if (!candidates.first && !candidates.second) {
      throw new Error(
        "Passkey did not return a PRF output — cannot regenerate the wallet master key (iOS 18+ required)",
      )
    }

    // Deliberately NO Keychain reseed and NO cache mutation here. The caller
    // derives each candidate's account address, verifies it against
    // expectedAddress, and only then calls commitSecret.
    return {
      authProvider,
      credentialId: resolvedId,
      pubkey: pubkeyBuf.toString("hex"),
      candidates,
      preferredSlot: anchorEntry?.prfSlot ?? "first",
      hasPersistedSlot: !!anchorEntry?.prfSlot,
      candidateSource: "webauthn",
      expectedAddress: anchorEntry?.l2Address,
      authenticatorType,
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
  private createSignFn(
    credentialId: string,
    authenticatorType: "platform" | "security-key" = "platform",
  ): (challenge: Buffer) => Promise<WebAuthnSignResult> {
    return async (challenge: Buffer): Promise<WebAuthnSignResult> => {
      const challengeHex = "0x" + Buffer.from(challenge).toString("hex")
      // A security-key account must sign via getSecurityKey, not the platform
      // sheet. The type is captured per-credential (the in-memory type at
      // create/recover, or local WebAuthnData on the restart path) so it
      // survives an app restart. The ongoing signer always FORCES the account's
      // authenticator (never a combined sheet).
      // Bracket the native passkey assertion (a user-paced system modal) so
      // time-based proving affordances can pause — e.g. the paylink "Cancel
      // (Ns)" countdown. `try/finally` guarantees `signing-end` fires even if
      // the user cancels the sheet or the assertion throws.
      provingProgress.emitSigningStart()
      let result
      try {
        result = await this.passkeyAPI.sign(challengeHex, credentialId, {
          mode: authenticatorType,
        })
      } finally {
        provingProgress.emitSigningEnd()
      }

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
