import { Fr } from "@aztec/aztec.js/fields"
import { p256 } from "@noble/curves/p256"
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
  type WebAuthnSignResult,
  WebAuthnAlphaAuthProvider,
  computeIntentsOnlySignatureHash,
  deriveMskFromPrfOutput,
} from "@obsidion/sdk"
import {
  BrowserPasskeyCeremony,
  type PasskeyAssertResult,
  type PasskeyCeremony,
} from "./passkeyCeremony"
import { candidatePubkeys, recoverPubkeyFromAssertions } from "./pubkeyRecovery"
import { makeWebauthnSignFn } from "./webauthnSigning"
import { WebPasskeyIdentityMap } from "./WebPasskeyIdentityMap"

/**
 * The message the account's first sponsored batch has the passkey sign (the setup leg's
 * intents-only witness). It carries no account or nonce, so any PRF-reading assertion can sign it
 * up front and the first `createAuthWit` over it costs no second prompt.
 */
let setupChallenge: Promise<Buffer> | undefined
const getSetupChallenge = () =>
  (setupChallenge ??= computeIntentsOnlySignatureHash([]).then((h) => h.toBuffer()))

/** A signature taken during an unlock assertion, handed to the signer for the matching message. */
interface Presigned {
  challenge: Buffer
  result: WebAuthnSignResult
}

const toSignResult = (assertion: PasskeyAssertResult): WebAuthnSignResult => ({
  signature: p256.Signature.fromDER(assertion.signatureDer).normalizeS().toCompactRawBytes(),
  authenticatorData: assertion.authenticatorData,
  clientDataJSON: assertion.clientDataJSON,
})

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

  private buildProvider(
    pubkey: Uint8Array,
    credentialId: string,
    presigned?: Presigned,
  ): WebAuthnAlphaAuthProvider {
    const buf = Buffer.from(pubkey)
    const sign = makeWebauthnSignFn(this.ceremony, this.rpId, credentialId, {
      prfSalt: MSK_PRF_SALT,
      onPrf: (prfFirst) => this.absorbPrf(prfFirst),
    })
    let held = presigned
    const provider = new WebAuthnAlphaAuthProvider(
      buf.subarray(0, 32),
      buf.subarray(32, 64),
      async (challenge: Buffer) => {
        if (held && held.challenge.equals(challenge)) {
          const { result } = held
          held = undefined
          return result
        }
        return sign(challenge)
      },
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
    let presigned: Presigned | undefined
    if (!rotating && !prfOutput) {
      // Some authenticators (security keys) only return PRF on assertion. That assertion signs
      // the setup message, so the account's first batch costs no further prompt.
      updateStatus?.("Reading key material…")
      const challenge = await getSetupChallenge()
      const chained = await this.ceremony.assert({
        rpId: this.rpId,
        challenge: new Uint8Array(challenge),
        credentialIds: [created.credentialId],
        prfFirstSalt: MSK_PRF_SALT,
      })
      prfOutput = chained.prfFirst
      presigned = { challenge, result: toSignResult(chained) }
    }
    if (!rotating && !prfOutput) {
      throw new Error(
        "This passkey provider returned no PRF output; a wallet key cannot be derived. " +
          "Use a PRF-capable provider (iCloud Keychain, Google Password Manager, YubiKey 5).",
      )
    }

    const secretKey = rotating ? this.msk! : deriveMskFromPrfOutput(prfOutput!)
    const authProvider = this.buildProvider(created.pubkey, created.credentialId, presigned)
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

  /** The credential this origin derives its wallet key from, if one was recorded. */
  async rootCredentialId(): Promise<string | undefined> {
    return (await this.identityMap.getMskRoot())?.credentialId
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
    // A recorded root passkey is named to the authenticator, so the browser never asks the user
    // to pick one; only a fresh device (no record) falls back to the discoverable-credential list.
    const rootId = credentialId ?? (await this.identityMap.getMskRoot())?.credentialId
    const known = rootId ? await this.identityMap.get(rootId) : undefined
    const challenge = await getSetupChallenge()
    const assertion = await this.ceremony.assert({
      rpId: this.rpId,
      challenge: new Uint8Array(challenge),
      credentialIds: rootId ? [rootId] : undefined,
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
      authProvider: this.buildProvider(pubkey, assertion.credentialId, {
        challenge,
        result: toSignResult(assertion),
      }),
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

  /**
   * A passkey another origin of this RP created (the campaign funnel), identified by the hand-off:
   * one assertion reads the PRF and signs the setup message, and the hinted public key is checked
   * against that signature before anything is committed. A hint the signature does not match
   * throws, never selects a key.
   */
  async adoptKnownPasskey(hint: {
    credentialId: string
    pubkeyHex: string
  }): Promise<RecoverPasskeyResult> {
    const challenge = await getSetupChallenge()
    const assertion = await this.ceremony.assert({
      rpId: this.rpId,
      challenge: new Uint8Array(challenge),
      credentialIds: [hint.credentialId],
      prfFirstSalt: MSK_PRF_SALT,
    })
    if (!assertion.prfFirst) {
      throw new Error(
        "The asserted passkey returned no PRF output; cannot re-derive the wallet key",
      )
    }
    const wanted = hint.pubkeyHex.toLowerCase().replace(/^0x/, "")
    if (!(await candidatePubkeys(assertion)).includes(wanted)) {
      throw new Error("The hand-off's passkey key does not match the passkey that signed")
    }
    const pubkey = new Uint8Array(Buffer.from(wanted, "hex"))
    return {
      authProvider: this.buildProvider(pubkey, assertion.credentialId, {
        challenge,
        result: toSignResult(assertion),
      }),
      credentialId: assertion.credentialId,
      pubkey: wanted,
      candidates: { first: deriveMskFromPrfOutput(assertion.prfFirst) },
      preferredSlot: "first",
      hasPersistedSlot: false,
      candidateSource: "webauthn",
    }
  }

  clear(): void {
    this.msk = undefined
    this.authProvider = undefined
    this.derivedKeys.clear()
  }
}
