import { Fr } from "@aztec/aztec.js/fields"
import { p256 } from "@noble/curves/p256"
import { PASSKEY_RP_NAME } from "@obsidion/core/constants"
import {
  DOMAIN_SEPARATORS,
  deriveKeyFromSecret,
  selectRecoveredMsk,
  type IStorageAdapter,
} from "@obsidion/front-core"
import {
  BrowserPasskeyCeremony,
  type DevicePosture,
  NoPrfError,
  type PasskeyAssertResult,
  type PasskeyCeremony,
  type PasskeyHint,
  type PhoneReach,
  type PrfCandidates,
  RotatedCredentialError,
  candidatePubkeys,
  candidatesFrom,
  checkRoute,
  currentDevicePosture,
  currentPhoneReach,
  hintsFor,
  preferredSlot,
  recordPasskeyEnvironment,
  recoverPubkeyFromAssertions,
  runPasskeyAssertion,
  runPasskeyCreation,
} from "@obsidion/passkey-web"
import {
  clearActiveCredentialId,
  clearActiveStorage,
  clearCachedMsk,
  getActiveCredentialId,
  getActiveStorageId,
  readCachedMsk,
  setActiveCredentialId,
  setActiveStorageId,
  storageIdFromSecret,
  writeCachedMsk,
  type CachedMsk,
} from "../storage/activeStorage"
import type { HandoffMaterial } from "../storage/handoffMaterial"
import {
  type AlphaAuthProvider,
  type AlphaAuthService,
  type CommitSecretInput,
  type PrfSlot,
  type RecoverPasskeyResult,
  type RecoveryMetadata,
  type WebAuthnSignResult,
  WebAuthnAlphaAuthProvider,
  computeIntentsOnlySignatureHash,
  deriveMskFromPrfOutput,
} from "@obsidion/sdk"
import { PASSKEY_ENVIRONMENT_KEY } from "./passkeyEnvironmentKey"
import { NoPasskeySessionError, SessionChangedError } from "./sessionErrors"
import { makeWebauthnSignFn } from "./webauthnSigning"
import { WebPasskeyIdentityMap } from "./WebPasskeyIdentityMap"

/**
 * The message the account's first sponsored batch has the passkey sign. No account or nonce in it,
 * so any PRF-reading assertion can sign it up front and the first `createAuthWit` costs no prompt.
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

/** The package's PRF candidates as the field elements the wallet's anchors compare. */
const toFrCandidates = (prf: PrfCandidates): RecoverPasskeyResult["candidates"] => ({
  first: prf.first && deriveMskFromPrfOutput(prf.first),
  second: prf.second && deriveMskFromPrfOutput(prf.second),
})

/** Which passkey a recovery ceremony asks for; `discover` leaves the browser's list open. */
export type RecoverPasskeyRequest = { credentialId?: string; discover?: boolean }

/** The stored account as a restore compares it: who signs for it and where it lives. */
export type StoredAccountSnapshot =
  | { kind: "webauthn"; credentialId: string; pubkey: string; address: string }
  | { kind: "other" }

const hexBytes = (hex: string) => new Uint8Array(Buffer.from(hex.replace(/^0x/i, ""), "hex"))
const sameHex = (a: string, b: string) =>
  a.replace(/^0x/i, "").toLowerCase() === b.replace(/^0x/i, "").toLowerCase()
export type WebAlphaAuthServiceOptions = {
  storage: IStorageAdapter
  /** Production: `"auth.zk.money"` (via related-origins). Dev/e2e: `"localhost"`. */
  rpId: string
  rpName?: string
  ceremony?: PasskeyCeremony
  posture?: () => DevicePosture
  /** Steering for laptop ceremonies; `null` sends none (the e2e build's virtual authenticators). */
  laptopHints?: readonly PasskeyHint[] | null
  /** Provider ids admitted beyond the measured set; only the e2e build passes any. */
  extraProviders?: readonly string[]
}

/**
 * Browser `AlphaAuthService`: passkey signing + PRF-derived MSK.
 *
 * Every ceremony rule comes from `@obsidion/passkey-web`; this service adds what only the wallet
 * knows — its record of the credential, the anchors, the setup signature and the cache.
 *
 * The MSK lives in memory and, once committed, in this origin's local storage in the clear: an
 * accepted risk, since anyone with the browser profile reads it. A cold session restores from that
 * cache only once the key proves out against the stored account, and a cache that fails is dropped
 * with the service left locked — `getSecretKey()` returning `undefined`.
 */
export class WebAlphaAuthService implements AlphaAuthService {
  private readonly ceremony: PasskeyCeremony
  private readonly identityMap: WebPasskeyIdentityMap
  readonly rpId: string
  private readonly rpName: string
  private readonly posture: () => DevicePosture
  private readonly laptopHints: readonly PasskeyHint[] | null | undefined
  private readonly extraProviders: readonly string[] | undefined
  private readonly probeEnabled: boolean
  /** The route the user picked on the steps sheet; every ceremony until the next pick uses it. */
  private laptopRoute: readonly PasskeyHint[] | undefined

  private msk?: Fr
  private authProvider?: AlphaAuthProvider
  private unlocking?: Promise<void>
  private restoring?: Promise<void>
  /** Set by a sign-out's fence: no restore until the next commit, whatever the store still holds. */
  private restoreSuppressed = false
  /** Advances on every commit and clear, so a restore that awaited across one installs nothing. */
  private epoch = 0
  private deriveAddress?: (msk: Fr) => Promise<string>
  private readAccount?: () => Promise<StoredAccountSnapshot | null>
  private readonly derivedKeys = new Map<string, Uint8Array>()

  constructor(options: WebAlphaAuthServiceOptions) {
    this.ceremony = options.ceremony ?? new BrowserPasskeyCeremony()
    this.identityMap = new WebPasskeyIdentityMap(options.storage, options.rpId)
    this.rpId = options.rpId
    this.rpName = options.rpName ?? PASSKEY_RP_NAME
    this.posture = options.posture ?? currentDevicePosture
    this.laptopHints = options.laptopHints
    this.extraProviders = options.extraProviders
    this.probeEnabled = options.laptopHints !== null
  }

  /**
   * Which authenticator the user said would answer, from the steps sheet. Sent as the browser's UI
   * hint so its own sheet opens on that device instead of the one it prefers; the route, backup and
   * provider checks still decide what the answer is worth. A configuration that sends no hints
   * (the browser tests) keeps sending none.
   */
  useLaptopRoute(hints: readonly PasskeyHint[]): void {
    if (this.laptopHints === null) return
    this.laptopRoute = hints
  }

  /** The hints a ceremony sends: the picked route, else whatever the caller configured. */
  private get hints(): readonly PasskeyHint[] | null | undefined {
    return this.laptopHints === null ? null : this.laptopRoute ?? this.laptopHints
  }

  /** Credential behind each provider, persisted as the session's passkey only once its MSK commits. */
  private readonly providerCredential = new WeakMap<AlphaAuthProvider, string>()

  /** The wallet's address derivation; a cache restore proves the key with it. */
  setAddressDeriver(derive: (msk: Fr) => Promise<string>): void {
    this.deriveAddress = derive
  }

  /** The stored account's signer and address; a cache restore checks the key against it. */
  setAccountReader(read: () => Promise<StoredAccountSnapshot | null>): void {
    this.readAccount = read
  }

  /** A signing provider for a known passkey; no ceremony, so the first setup message costs a prompt. */
  providerFor(passkey: { credentialId: string; pubkeyHex: string }): AlphaAuthProvider {
    return this.buildProvider(hexBytes(passkey.pubkeyHex), passkey.credentialId)
  }

  /** One PRF-reading assertion that also signs the setup message, checked against the route. */
  private async assertForRecovery(posture: DevicePosture, credentialIds?: string[]) {
    const challenge = await getSetupChallenge()
    const assertion = await runPasskeyAssertion(this.ceremony, {
      posture,
      rpId: this.rpId,
      challenge: new Uint8Array(challenge),
      credentialIds,
      laptopHints: this.hints,
      observe: async ({ result }) => {
        // Assertions carry no provider id; the creation record does, when this browser made the
        // key. The record waits on Client Hints and never holds the ceremony.
        const known = await this.identityMap.get(result.credentialId)
        void recordPasskeyEnvironment(
          { aaguid: known?.prfAaguid, posture },
          PASSKEY_ENVIRONMENT_KEY,
        )
      },
    })
    const presigned: Presigned = { challenge, result: toSignResult(assertion) }
    return { assertion, presigned }
  }

  /** This browser's record for the credential. A rotated signing credential never derives the key. */
  private async rootRecord(credentialId: string): Promise<RecoveryMetadata | undefined> {
    const record = await this.identityMap.get(credentialId)
    if (record && !record.isMskRoot) throw new RotatedCredentialError()
    return record
  }

  /**
   * Whether this browser can hand a ceremony to a phone. Asked by the screens before the phone
   * explainer, never by the ceremonies. Off under the e2e seam, whose authenticators report none.
   */
  async probePhoneReach(): Promise<PhoneReach> {
    if (!this.probeEnabled) return "unknown"
    return currentPhoneReach(this.posture())
  }

  private recovered(
    assertion: PasskeyAssertResult,
    candidates: RecoverPasskeyResult["candidates"],
    pubkey: Uint8Array,
    presigned: Presigned,
    record: RecoveryMetadata | undefined,
  ): RecoverPasskeyResult {
    return {
      authProvider: this.buildProvider(pubkey, assertion.credentialId, presigned),
      credentialId: assertion.credentialId,
      pubkey: Buffer.from(pubkey).toString("hex"),
      candidates,
      preferredSlot: preferredSlot(assertion.authenticatorAttachment, record?.prfSlot),
      hasPersistedSlot: record?.prfSlot !== undefined,
      candidateSource: "webauthn",
      expectedAddress: record?.l2Address,
      authenticatorType: record?.authenticatorType ?? "platform",
    }
  }

  private buildProvider(
    pubkey: Uint8Array,
    credentialId: string,
    presigned?: Presigned,
  ): WebAuthnAlphaAuthProvider {
    const buf = Buffer.from(pubkey)
    const sign = makeWebauthnSignFn(this.ceremony, this.rpId, credentialId)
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

  async getAuthProvider(): Promise<AlphaAuthProvider | undefined> {
    if (!this.msk) await this.restoreFromCache()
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
    if (!this.msk) await this.restoreFromCache()
    return this.msk
  }

  /** Install the cached key without a ceremony, once every check passes. One restore at a time. */
  private restoreFromCache(): Promise<void> {
    if (this.msk || this.restoreSuppressed || !this.deriveAddress || !this.readAccount) {
      return Promise.resolve()
    }
    if (!this.restoring) {
      const run = this.runRestore().finally(() => {
        if (this.restoring === run) this.restoring = undefined
      })
      this.restoring = run
    }
    return this.restoring
  }

  private async runRestore(): Promise<void> {
    const cache = readCachedMsk()
    if (!cache) return
    const epoch = this.epoch
    const storageId = getActiveStorageId()
    const credentialId = getActiveCredentialId()
    const proof = await this.proveCache(cache, storageId, credentialId)
    // A commit or a sign-out landed while this restore awaited: it owns the session now.
    if (this.epoch !== epoch) return
    if (proof.kind === "unknown") return
    if (proof.kind === "invalid") {
      this.dropInvalidCache(cache, storageId, credentialId)
      return
    }
    this.msk = proof.msk
    this.derivedKeys.clear()
    this.authProvider = this.buildProvider(hexBytes(proof.record.pubkey), cache.credentialId)
  }

  /**
   * Drop a cache that failed its proof. A failed tuple naming the active session takes the session
   * with it, since that account is not this key's. One tab per origin, so plain removal is enough.
   */
  private dropInvalidCache(
    cache: CachedMsk,
    storageId: string | null,
    credentialId: string | null,
  ): void {
    if (storageId && cache.storageId === storageId && cache.credentialId === credentialId) {
      clearActiveStorage()
    } else {
      // A blob for another session, or one with no session at all: the blob goes, nothing else.
      clearCachedMsk()
    }
  }

  /**
   * Whether the cache is this session's key for this browser's account. `unknown` means the check
   * could not run, which leaves the cache in place for the next attempt.
   */
  private async proveCache(
    cache: CachedMsk,
    storageId: string | null,
    credentialId: string | null,
  ): Promise<
    { kind: "valid"; msk: Fr; record: RecoveryMetadata } | { kind: "invalid" } | { kind: "unknown" }
  > {
    const { deriveAddress, readAccount } = this
    if (!deriveAddress || !readAccount) return { kind: "unknown" }
    if (!storageId || storageId !== cache.storageId || credentialId !== cache.credentialId) {
      return { kind: "invalid" }
    }
    const record = await this.identityMap.get(cache.credentialId)
    if (!record?.l2Address || !record.isMskRoot) return { kind: "invalid" }
    let msk: Fr
    try {
      msk = Fr.fromHexString(cache.msk)
    } catch {
      return { kind: "invalid" }
    }
    if ((await storageIdFromSecret(new Uint8Array(msk.toBuffer()))) !== cache.storageId) {
      return { kind: "invalid" }
    }
    let snapshot: StoredAccountSnapshot | null
    let derived: string
    try {
      snapshot = await readAccount()
      derived = await deriveAddress(msk)
    } catch {
      return { kind: "unknown" }
    }
    if (
      snapshot?.kind !== "webauthn" ||
      snapshot.credentialId !== cache.credentialId ||
      !sameHex(snapshot.pubkey, record.pubkey) ||
      !sameHex(derived, record.l2Address) ||
      !sameHex(derived, snapshot.address)
    ) {
      return { kind: "invalid" }
    }
    return { kind: "valid", msk, record }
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
    prfSlot?: PrfSlot
    prfAaguid?: string
    authenticatorType?: "platform" | "security-key"
  }> {
    const posture = this.posture()
    updateStatus?.("Creating passkey…")
    // `securityKey` is deliberately not persisted: every record says "platform". The real class
    // turns on front-core's no-anchor commit branch, which lands with the screen that warns the user.
    const { created, chained, slot, prfOutput } = await runPasskeyCreation(this.ceremony, {
      posture,
      rpId: this.rpId,
      rpName: this.rpName,
      userName: accountName,
      laptopHints: this.hints,
      extraProviders: this.extraProviders,
      // The chained assertion signs the setup message, so the account's first batch costs no
      // further prompt.
      challengeForChained: async () => {
        updateStatus?.("Reading key material…")
        return new Uint8Array(await getSetupChallenge())
      },
      observe: ({ phase, result }) => {
        // Only the creation response carries the provider id; a chained assertion must not
        // overwrite it with unknown. The record waits on Client Hints and never holds the ceremony.
        if (phase === "created") {
          void recordPasskeyEnvironment({ aaguid: result.aaguid, posture }, PASSKEY_ENVIRONMENT_KEY)
        }
      },
    })
    const presigned: Presigned | undefined = chained
      ? { challenge: await getSetupChallenge(), result: toSignResult(chained) }
      : undefined

    const secretKey = deriveMskFromPrfOutput(prfOutput)
    const authProvider = this.buildProvider(created.pubkey, created.credentialId, presigned)

    return {
      authProvider,
      credentialId: created.credentialId,
      pubkey: Buffer.from(created.pubkey).toString("hex"),
      secretKey,
      prfSlot: slot,
      prfAaguid: created.aaguid,
      authenticatorType: "platform",
    }
  }

  /** The credential this origin derives its wallet key from, if one was recorded. */
  async rootCredentialId(): Promise<string | undefined> {
    return (await this.identityMap.getMskRoot())?.credentialId
  }

  async recordRecoveryMetadata(meta: RecoveryMetadata): Promise<void> {
    await this.identityMap.upsert(meta)
  }

  /**
   * Nothing is held or pointed at until every value the switch needs exists. The key and the tab's
   * binding move together under the lock before anything touches the store, so every write that
   * follows lands under the new session whatever the store does. A blocked or full localStorage
   * leaves the session in memory only, never a partial tuple on disk.
   */
  async commitSecret(input: CommitSecretInput): Promise<void> {
    await this.commit(input)
  }

  /** `stillOwns` lets a ceremony that outlived its session (a commit or clear landed while its
   * prompt was open) write nothing. The writes are synchronous, so one tab needs no lock. */
  private async commit(input: CommitSecretInput, stillOwns?: () => boolean): Promise<boolean> {
    const storageId = await storageIdFromSecret(new Uint8Array(input.secretKey.toBuffer()))
    const credentialId = this.providerCredential.get(input.authProvider)
    if (stillOwns && !stillOwns()) return false
    this.epoch++
    this.restoreSuppressed = false
    this.msk = input.secretKey
    this.authProvider = input.authProvider
    this.derivedKeys.clear()
    try {
      setActiveStorageId(storageId)
      if (credentialId) {
        setActiveCredentialId(credentialId)
        writeCachedMsk({ v: 1, storageId, credentialId, msk: input.secretKey.toString() })
      } else {
        clearActiveCredentialId()
        clearCachedMsk()
      }
    } catch (err) {
      try {
        clearActiveStorage()
      } catch {
        // The store refused the writes; it refuses the removals too.
      }
      console.warn("session not persisted; the key stays in memory for this tab only", err)
    }
    return true
  }

  isUnlocked(): boolean {
    return this.msk !== undefined
  }

  /**
   * Warm-session unlock: one assertion re-derives the MSK, which is verified against this browser's
   * own record and committed. Only the in-memory key was lost to the refresh, so no L1 lookup or L2
   * re-register is needed. Bound to this tab's session credential, so a session with no record for
   * it goes through /enter rather than to whichever root is newest on the device. A session that
   * changed while the prompt was open throws `SessionChangedError` — whoever changed it owns the tab.
   */
  async unlock(deriveAddress: (msk: Fr) => Promise<string>): Promise<void> {
    await this.restoreFromCache()
    if (this.msk) return
    // Concurrent callers share one ceremony: a second passkey request while the first is up is
    // what the browser rejects with "A request is already pending."
    this.unlocking ??= this.runUnlock(deriveAddress).finally(() => {
      this.unlocking = undefined
    })
    return this.unlocking
  }

  private async runUnlock(deriveAddress: (msk: Fr) => Promise<string>): Promise<void> {
    const storageId = getActiveStorageId()
    const credentialId = getActiveCredentialId()
    const epoch = this.epoch
    const record = credentialId ? await this.identityMap.get(credentialId) : undefined
    if (!storageId || !credentialId || !record?.l2Address) throw new NoPasskeySessionError()
    const recovered = await this.recoverPasskey(credentialId)
    const msk = await selectRecoveredMsk(recovered, deriveAddress)
    const committed = await this.commit(
      { secretKey: msk, authProvider: recovered.authProvider },
      () => this.epoch === epoch,
    )
    if (!committed) throw new SessionChangedError()
  }

  /**
   * One assertion reads both PRF slots and signs the setup message. Nothing is committed here — the
   * caller derives each candidate's address and lets an anchor pick. A browser with no record for
   * the credential takes a second assertion to recover the public key. This browser's own record is
   * checked before the package's gates, so a rotated credential is refused whatever it carried.
   */
  async recoverPasskey(request?: string | RecoverPasskeyRequest): Promise<RecoverPasskeyResult> {
    const posture = this.posture()
    const asked = typeof request === "string" ? { credentialId: request } : request
    // A recorded root passkey is named to the authenticator, so the browser never asks the user to
    // pick. `discover` and a fresh device leave the list open, offering every passkey for the RP.
    const rootId = asked?.discover
      ? undefined
      : asked?.credentialId ?? (await this.identityMap.getMskRoot())?.credentialId
    const { assertion, presigned } = await this.assertForRecovery(
      posture,
      rootId ? [rootId] : undefined,
    )
    const record = await this.rootRecord(assertion.credentialId)
    const candidates = toFrCandidates(candidatesFrom(assertion))

    let pubkey: Uint8Array
    if (record) {
      pubkey = new Uint8Array(Buffer.from(record.pubkey, "hex"))
    } else {
      // Fresh browser: one signature yields two candidate keys, a second one settles it.
      const second = await this.ceremony.assert({
        rpId: this.rpId,
        challenge: crypto.getRandomValues(new Uint8Array(32)),
        credentialIds: [assertion.credentialId],
        hints: hintsFor(posture, this.hints),
      })
      checkRoute(posture, second.authenticatorAttachment, false)
      pubkey = await recoverPubkeyFromAssertions(assertion, second)
    }
    return this.recovered(assertion, candidates, pubkey, presigned, record)
  }

  /**
   * A passkey another origin of this RP created (the campaign funnel), identified by the hand-off.
   * The hinted public key is checked against the assertion's signature before anything is committed:
   * a hint the signature does not match throws, and never selects a key.
   */
  async adoptKnownPasskey(hint: {
    credentialId: string
    pubkeyHex: string
  }): Promise<RecoverPasskeyResult> {
    const posture = this.posture()
    const { assertion, presigned } = await this.assertForRecovery(posture, [hint.credentialId])
    const record = await this.rootRecord(assertion.credentialId)
    const candidates = toFrCandidates(candidatesFrom(assertion))
    const wanted = hint.pubkeyHex.toLowerCase().replace(/^0x/, "")
    if (!(await candidatePubkeys(assertion)).includes(wanted)) {
      throw new Error("The hand-off's passkey key does not match the passkey that signed")
    }
    const pubkey = new Uint8Array(Buffer.from(wanted, "hex"))
    return this.recovered(assertion, candidates, pubkey, presigned, record)
  }

  /**
   * A recovery result from material the campaign bridge left, with no ceremony. A record for the
   * credential naming another key is the rotated-credential refusal, the same as after a ceremony.
   */
  async recoverFromHandoffMaterial(material: HandoffMaterial): Promise<RecoverPasskeyResult> {
    const record = await this.rootRecord(material.credentialId)
    if (record && !sameHex(record.pubkey, material.pubkeyHex)) throw new RotatedCredentialError()
    const candidates: RecoverPasskeyResult["candidates"] = {}
    for (const slot of ["first", "second"] as const) {
      const hex = material.candidates[slot]
      if (!hex) continue
      try {
        candidates[slot] = Fr.fromHexString(hex)
      } catch {
        // A candidate that is not a field element is no candidate.
      }
    }
    if (!candidates.first && !candidates.second) throw new NoPrfError()
    const pubkey = material.pubkeyHex.replace(/^0x/i, "").toLowerCase()
    return {
      authProvider: this.providerFor({ credentialId: material.credentialId, pubkeyHex: pubkey }),
      credentialId: material.credentialId,
      pubkey,
      candidates,
      preferredSlot: record?.prfSlot ?? "first",
      hasPersistedSlot: false,
      candidateSource: "webauthn",
      expectedAddress: record?.l2Address,
      authenticatorType: record?.authenticatorType ?? "platform",
    }
  }

  /**
   * A recovery result from the key this session already holds, under the passkey it is bound to.
   * One candidate anchored on the record's address; nothing when locked or unbound.
   */
  async recoverFromCache(): Promise<RecoverPasskeyResult | undefined> {
    if (!this.msk) await this.restoreFromCache()
    const credentialId = getActiveCredentialId()
    if (!this.msk || !this.authProvider || !credentialId) return undefined
    const record = await this.rootRecord(credentialId)
    if (!record?.l2Address) return undefined
    const slot = record.prfSlot ?? "first"
    return {
      authProvider: this.authProvider,
      credentialId,
      pubkey: record.pubkey,
      candidates: { [slot]: this.msk },
      preferredSlot: slot,
      hasPersistedSlot: false,
      candidateSource: "webauthn",
      expectedAddress: record.l2Address,
      authenticatorType: record.authenticatorType ?? "platform",
    }
  }

  /** Drop the key from memory. A cache that still exists restores it on the next read. */
  clear(): void {
    this.epoch++
    this.msk = undefined
    this.authProvider = undefined
    this.restoring = undefined
    this.derivedKeys.clear()
  }

  /**
   * A sign-out's fence: the key leaves memory and no cache restores it until the next commit, so the
   * tuple's removal can follow under the lock without a read slipping between.
   */
  lockOut(): void {
    this.clear()
    this.restoreSuppressed = true
  }
}
