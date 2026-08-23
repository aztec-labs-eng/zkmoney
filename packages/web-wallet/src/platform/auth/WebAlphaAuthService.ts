import { Fr } from "@aztec/aztec.js/fields"
import { DOMAIN_SEPARATORS, deriveKeyFromSecret, type IStorageAdapter } from "@obsidion/front-core"
import {
  getActiveCredentialId,
  setActiveCredentialId,
  setActiveStorageId,
  storageIdFromSecret,
} from "../storage/activeStorage"
import {
  type AlphaAuthProvider,
  type AlphaAuthService,
  type CommitSecretInput,
  MSK_PRF_SALT,
  type RecoverPasskeyResult,
  type RecoveryMetadata,
  WebAuthnAlphaAuthProvider,
  deriveMskFromPrfOutput,
} from "@obsidion/sdk"
import { BrowserPasskeyCeremony, type PasskeyCeremony } from "./passkeyCeremony"
import { candidatePubkeys, recoverPubkeyFromAssertions } from "./pubkeyRecovery"
import { makeWebauthnSignFn } from "./webauthnSigning"
import { WebPasskeyIdentityMap } from "./WebPasskeyIdentityMap"

export type WebAlphaAuthServiceOptions = {
  storage: IStorageAdapter
  /** Production: `"auth.zk.money"` (via related-origins). Dev/e2e: `"localhost"`. */
  rpId: string
  rpName?: string
  ceremony?: PasskeyCeremony
}

/**
 * Browser `AlphaAuthService`: passkey signing + PRF-derived MSK.
 *
 * The browser always applies the WebAuthn-L3 contextualization itself, so a
 * single `eval.first = MSK_PRF_SALT` evaluation yields the canonical value the
 * account is bound to (mobile's dual-salt AAGUID pick is an iOS-native-only
 * concern; the recorded slot is always `"first"` here).
 *
 * The MSK is held in memory only — there is no at-rest MSK on web. A cold
 * session re-derives it from the passkey (`recoverPasskey` → caller verifies
 * the derived address → `commitSecret`), so `getSecretKey()` returning
 * `undefined` means "locked", exactly like mobile's pre-unlock state.
 */
export class WebAlphaAuthService implements AlphaAuthService {
  private readonly ceremony: PasskeyCeremony
  private readonly identityMap: WebPasskeyIdentityMap
  private readonly rpId: string
  private readonly rpName: string

  private msk?: Fr
  private authProvider?: AlphaAuthProvider
  private unlocking?: Promise<void>
  private readonly derivedKeys = new Map<string, Uint8Array>()

  constructor(options: WebAlphaAuthServiceOptions) {
    this.ceremony = options.ceremony ?? new BrowserPasskeyCeremony()
    this.identityMap = new WebPasskeyIdentityMap(options.storage, options.rpId)
    this.rpId = options.rpId
    this.rpName = options.rpName ?? "zk.money"
  }

  /** Credential behind each provider, persisted as the session's passkey only once its MSK commits. */
  private readonly providerCredential = new WeakMap<AlphaAuthProvider, string>()

  private buildProvider(pubkey: Uint8Array, credentialId: string): WebAuthnAlphaAuthProvider {
    const buf = Buffer.from(pubkey)
    const provider = new WebAuthnAlphaAuthProvider(
      buf.subarray(0, 32),
      buf.subarray(32, 64),
      makeWebauthnSignFn(this.ceremony, this.rpId, credentialId, {
        prfSalt: MSK_PRF_SALT,
        onPrf: (prfFirst) => this.absorbPrf(prfFirst),
      }),
    )
    this.providerCredential.set(provider, credentialId)
    return provider
  }

  /**
   * Commit the MSK from a signing assertion's PRF output when the session is
   * locked — so the first signature after a cold load unlocks in the SAME
   * ceremony (no separate unlock prompt). No-op once unlocked.
   */
  private absorbPrf(prfFirst?: Uint8Array): void {
    if (this.msk || !prfFirst) return
    this.msk = deriveMskFromPrfOutput(prfFirst)
    this.derivedKeys.clear()
  }

  async getAuthProvider(): Promise<AlphaAuthProvider | undefined> {
    if (this.authProvider) return this.authProvider
    const root = await this.identityMap.getMskRoot()
    if (!root) return undefined
    this.authProvider = this.buildProvider(
      new Uint8Array(Buffer.from(root.pubkey, "hex")),
      root.credentialId,
    )
    return this.authProvider
  }

  async getSecretKey(): Promise<Fr | undefined> {
    return this.msk
  }

  async getDerivedKey(domain: string): Promise<Uint8Array> {
    if (DOMAIN_SEPARATORS[domain] === undefined) {
      throw new Error(`Unknown derived-key domain: ${domain}`)
    }
    const hit = this.derivedKeys.get(domain)
    if (hit) return hit
    if (!this.msk) {
      throw new Error("MSK is not available; unlock (recover + commit) before deriving keys")
    }
    const key = await deriveKeyFromSecret(this.msk, domain)
    this.derivedKeys.set(domain, key)
    return key
  }

  async createPasskey(
    accountName: string,
    updateStatus?: (status: string) => void,
  ): Promise<{
    authProvider: AlphaAuthProvider
    credentialId: string
    pubkey: string
    secretKey: Fr
    prfSlot?: "first" | "second"
    prfAaguid?: string
    authenticatorType?: "platform" | "security-key"
  }> {
    updateStatus?.("Creating passkey…")
    const created = await this.ceremony.create({
      rpId: this.rpId,
      rpName: this.rpName,
      userName: accountName,
      prfFirstSalt: MSK_PRF_SALT,
    })

    // Rotation: an already-unlocked MSK is kept; the new credential only replaces the signer.
    const rotating = this.msk !== undefined

    let prfOutput = created.prfFirst
    if (!rotating && !prfOutput) {
      // Some authenticators (security keys) only return PRF on assertion.
      updateStatus?.("Reading key material…")
      const chained = await this.ceremony.assert({
        rpId: this.rpId,
        challenge: crypto.getRandomValues(new Uint8Array(32)),
        credentialIds: [created.credentialId],
        prfFirstSalt: MSK_PRF_SALT,
      })
      prfOutput = chained.prfFirst
    }
    if (!rotating && !prfOutput) {
      throw new Error(
        "This passkey provider returned no PRF output; a wallet key cannot be derived. " +
          "Use a PRF-capable provider (iCloud Keychain, Google Password Manager, YubiKey 5).",
      )
    }

    const secretKey = rotating ? this.msk! : deriveMskFromPrfOutput(prfOutput!)
    const authProvider = this.buildProvider(created.pubkey, created.credentialId)
    this.authProvider = authProvider

    return {
      authProvider,
      credentialId: created.credentialId,
      pubkey: Buffer.from(created.pubkey).toString("hex"),
      secretKey,
      prfSlot: "first",
      authenticatorType:
        created.authenticatorAttachment === "cross-platform" ? "security-key" : "platform",
    }
  }

  async recordRecoveryMetadata(meta: RecoveryMetadata): Promise<void> {
    await this.identityMap.upsert(meta)
  }

  async commitSecret(input: CommitSecretInput): Promise<void> {
    this.msk = input.secretKey
    this.authProvider = input.authProvider
    this.derivedKeys.clear()
    setActiveStorageId(await storageIdFromSecret(new Uint8Array(input.secretKey.toBuffer())))
    const credentialId = this.providerCredential.get(input.authProvider)
    if (credentialId) setActiveCredentialId(credentialId)
  }

  isUnlocked(): boolean {
    return this.msk !== undefined
  }

  /**
   * Warm-session unlock: re-derive the MSK from the mskRoot passkey (one
   * assertion) and commit it. The local identity map + OPFS PXE store already
   * hold the account, so — unlike /enter's cross-device recovery — no L1 claim
   * lookup or L2 re-register is needed; only the in-memory MSK was lost to the
   * refresh. No-op when already unlocked. Throws when no mskRoot credential
   * exists on this device (a fresh browser goes through /enter instead).
   */
  async unlock(): Promise<void> {
    if (this.msk) return
    // Concurrent callers share one ceremony. The unlock gate, a `/link` claim and a re-tapped
    // button can all land within the same window, and a second passkey request while the first
    // is up is exactly what the browser rejects with "A request is already pending."
    this.unlocking ??= this.runUnlock().finally(() => {
      this.unlocking = undefined
    })
    return this.unlocking
  }

  private async runUnlock(): Promise<void> {
    // The session's own passkey first: `getMskRoot()` is the newest root on the device, which is
    // another account's when several share this browser.
    const credentialId =
      getActiveCredentialId() ?? (await this.identityMap.getMskRoot())?.credentialId
    if (!credentialId) throw new Error("no passkey on this device — enter with your passkey first")
    const recovered = await this.recoverPasskey(credentialId)
    const msk = recovered.candidates.first
    if (!msk) throw new Error("the passkey returned no key material — cannot unlock")
    await this.commitSecret({ secretKey: msk, authProvider: recovered.authProvider })
  }

  async recoverPasskey(
    credentialId?: string,
    opts?: {
      /**
       * Pick the credential's key among a single assertion's recovered
       * candidates (e.g. against the r1 key onboarding installed on-chain).
       * Returning undefined falls back to a second assertion — signature
       * recovery alone yields two valid candidates.
       */
      selectPubkey?: (candidates: Uint8Array[], mskCandidate: Fr) => Promise<Uint8Array | undefined>
    },
  ): Promise<RecoverPasskeyResult> {
    const known = credentialId ? await this.identityMap.get(credentialId) : undefined
    const assertion = await this.ceremony.assert({
      rpId: this.rpId,
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      credentialIds: credentialId ? [credentialId] : undefined,
      prfFirstSalt: MSK_PRF_SALT,
    })

    const record = known ?? (await this.identityMap.get(assertion.credentialId))
    if (record && !record.isMskRoot) {
      throw new Error(
        "This passkey is a rotated signing credential; its PRF does not reproduce the account key. " +
          "Recover with the original onboarding passkey.",
      )
    }
    if (!assertion.prfFirst) {
      throw new Error(
        "The asserted passkey returned no PRF output; cannot re-derive the wallet key",
      )
    }

    // Fresh browser (no local record): the assertion carries no public key.
    // Recover it from the signature — one signature yields two candidates, so
    // either the caller's selector disambiguates (no extra prompt) or a second
    // assertion over a different payload does.
    let pubkey: Uint8Array | undefined
    if (record) {
      pubkey = new Uint8Array(Buffer.from(record.pubkey, "hex"))
    } else if (opts?.selectPubkey) {
      const candidates = (await candidatePubkeys(assertion)).map(
        (hex) => new Uint8Array(Buffer.from(hex, "hex")),
      )
      pubkey = await opts.selectPubkey(candidates, deriveMskFromPrfOutput(assertion.prfFirst))
    }
    if (!pubkey) {
      const second = await this.ceremony.assert({
        rpId: this.rpId,
        challenge: crypto.getRandomValues(new Uint8Array(32)),
        credentialIds: [assertion.credentialId],
      })
      pubkey = await recoverPubkeyFromAssertions(assertion, second)
    }

    return {
      authProvider: this.buildProvider(pubkey, assertion.credentialId),
      credentialId: assertion.credentialId,
      pubkey: Buffer.from(pubkey).toString("hex"),
      candidates: { first: deriveMskFromPrfOutput(assertion.prfFirst) },
      preferredSlot: record?.prfSlot ?? "first",
      hasPersistedSlot: record?.prfSlot !== undefined,
      candidateSource: "webauthn",
      expectedAddress: record?.l2Address,
      authenticatorType: record?.authenticatorType,
    }
  }

  clear(): void {
    this.msk = undefined
    this.authProvider = undefined
    this.derivedKeys.clear()
  }
}
