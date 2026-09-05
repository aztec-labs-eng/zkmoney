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
  bindSession,
  boundSession,
  clearActiveCredentialId,
  clearActiveStorage,
  clearCachedMsk,
  getActiveCredentialId,
  getActiveStorageId,
  readCachedMsk,
  setActiveCredentialId,
  setActiveStorageId,
  storageIdFromSecret,
  withSessionLock,
  writeCachedMsk,
  type CachedMsk,
  type SessionBinding,
} from "../storage/activeStorage"
import type { HandoffMaterial } from "../storage/handoffMaterial"
import {
  type AlphaAuthProvider,
  type AlphaAuthService,
  type CommitSecretInput,
  MSK_PRF_SALT,
  type PrfSlot,
  type RecoverPasskeyResult,
  type RecoveryMetadata,
  type WebAuthnSignResult,
  WebAuthnAlphaAuthProvider,
  computeIntentsOnlySignatureHash,
  contextualize,
  deriveMskFromPrfOutput,
} from "@obsidion/sdk"
import { currentDevicePosture, type DevicePosture } from "./devicePosture"
import { currentPhoneReach, type PhoneReach } from "./passkeyCapabilities"
import { recordPasskeyEnvironment } from "./passkeyEnvironment"
import {
  BrowserPasskeyCeremony,
  type PasskeyAssertResult,
  type PasskeyAttachment,
  type PasskeyCeremony,
  type PasskeyHint,
} from "./passkeyCeremony"
import {
  DeviceBoundPasskeyError,
  LocalPasskeyRequiredError,
  NoPasskeySessionError,
  NoPrfError,
  PhoneRequiredError,
  RotatedCredentialError,
  SessionChangedError,
  SingleSaltProviderError,
  UnsupportedProviderError,
} from "./passkeyErrors"
import { type UnsupportedProvider, unsupportedProviderFor } from "./passkeyProviders"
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

/** What one ceremony attested. Fields are never mixed across two ceremonies. */
type Evidence = {
  backupEligible?: boolean
  prfFirst?: Uint8Array
  prfSecond?: Uint8Array
}

const evidenceOf = (r: Evidence): Evidence => ({
  backupEligible: r.backupEligible,
  prfFirst: r.prfFirst,
  prfSecond: r.prfSecond,
})

const prfOf = (e: Evidence, slot: PrfSlot) => (slot === "first" ? e.prfFirst : e.prfSecond)

/** Readable flags and the slot this route binds to; anything less and an assertion has to stand in. */
const isComplete = (e: Evidence, slot: PrfSlot) =>
  e.backupEligible !== undefined && prfOf(e, slot) !== undefined

/** Local reads land the account's value in `second`, cross-device reads in `first` (the route table). */
const slotFor = (attachment: PasskeyAttachment): PrfSlot =>
  attachment === "platform" ? "second" : "first"

const deriveSafe = (out?: Uint8Array): Fr | undefined => {
  if (!out) return undefined
  try {
    return deriveMskFromPrfOutput(out)
  } catch {
    return undefined
  }
}

const DEFAULT_LAPTOP_HINTS: readonly PasskeyHint[] = ["hybrid"]

/** Which passkey a recovery ceremony asks for; `discover` leaves the browser's list open. */
export type RecoverPasskeyRequest = { credentialId?: string; discover?: boolean }

/** The stored account as a restore compares it: who signs for it and where it lives. */
export type StoredAccountSnapshot =
  | { kind: "webauthn"; credentialId: string; pubkey: string; address: string }
  | { kind: "other" }

const hexBytes = (hex: string) => new Uint8Array(Buffer.from(hex.replace(/^0x/i, ""), "hex"))
const sameHex = (a: string, b: string) =>
  a.replace(/^0x/i, "").toLowerCase() === b.replace(/^0x/i, "").toLowerCase()
const sameCache = (a: CachedMsk, b: CachedMsk) =>
  a.storageId === b.storageId && a.credentialId === b.credentialId && a.msk === b.msk
const sameSession = (a: SessionBinding | null, b: SessionBinding | null) =>
  a === b || (!!a && !!b && a.storageId === b.storageId && a.credentialId === b.credentialId)
/** Whether the pointers on disk name `session` right now (none at all, for no session). */
const pointersName = (session: SessionBinding | null) =>
  session
    ? getActiveStorageId() === session.storageId && getActiveCredentialId() === session.credentialId
    : getActiveStorageId() === null && getActiveCredentialId() === null

export type WebAlphaAuthServiceOptions = {
  storage: IStorageAdapter
  /** Production: `"auth.zk.money"` (via related-origins). Dev/e2e: `"localhost"`. */
  rpId: string
  rpName?: string
  ceremony?: PasskeyCeremony
  posture?: () => DevicePosture
  /** Steering for laptop ceremonies; `null` sends none (the e2e build's virtual authenticators). */
  laptopHints?: readonly PasskeyHint[] | null
  /** Managers refused at creation by id; defaults to the measured list. */
  unsupportedProviders?: readonly UnsupportedProvider[]
}

/**
 * Browser `AlphaAuthService`: passkey signing + PRF-derived MSK.
 *
 * A laptop asks a phone for the passkey (`cross-platform`); a phone uses its own (`platform`).
 * Every PRF ceremony sends both salts, and the attachment the browser reports picks the slot the
 * account is bound to. Reads on another route evaluate both slots and let an anchor decide.
 *
 * The MSK is held in memory and, once committed with its passkey, cached in the clear in this
 * origin's local storage beside the session pointers (an accepted risk: anyone with the browser
 * profile reads it). A cold session restores it from that cache without a ceremony, but only after
 * the key is proved against the stored account: the wallet injects an address deriver and an
 * account reader, and the cached key must re-derive the storage id, derive the recorded address,
 * and match the stored account's passkey. A cache that fails a check is removed with the pointers
 * and the service stays locked; a check the wallet cannot run yet leaves the cache for the next
 * read. Locked, the session re-derives from the passkey (`recoverPasskey` → caller verifies the
 * derived address → `commitSecret`). `getSecretKey()` returning `undefined` means "locked".
 * Sign-out removes the cache with the pointers.
 */
export class WebAlphaAuthService implements AlphaAuthService {
  private readonly ceremony: PasskeyCeremony
  private readonly identityMap: WebPasskeyIdentityMap
  readonly rpId: string
  private readonly rpName: string
  private readonly posture: () => DevicePosture
  private readonly laptopHints: readonly PasskeyHint[] | undefined
  private readonly unsupportedProviders: readonly UnsupportedProvider[] | undefined
  private readonly probeEnabled: boolean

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
  private secondSalt?: Promise<Uint8Array>
  private readonly derivedKeys = new Map<string, Uint8Array>()

  constructor(options: WebAlphaAuthServiceOptions) {
    this.ceremony = options.ceremony ?? new BrowserPasskeyCeremony()
    this.identityMap = new WebPasskeyIdentityMap(options.storage, options.rpId)
    this.rpId = options.rpId
    this.rpName = options.rpName ?? PASSKEY_RP_NAME
    this.posture = options.posture ?? currentDevicePosture
    this.laptopHints =
      options.laptopHints === null ? undefined : options.laptopHints ?? DEFAULT_LAPTOP_HINTS
    this.unsupportedProviders = options.unsupportedProviders
    this.probeEnabled = options.laptopHints !== null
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

  private async salts() {
    this.secondSalt ??= contextualize(MSK_PRF_SALT)
    return { prfFirstSalt: MSK_PRF_SALT, prfSecondSalt: await this.secondSalt }
  }

  private hintsFor(posture: DevicePosture) {
    return posture === "laptop" ? this.laptopHints : undefined
  }

  /** A laptop must have been answered by a phone; a phone, at creation, by itself. */
  private checkRoute(
    posture: DevicePosture,
    attachment: PasskeyAttachment | undefined,
    creating: boolean,
  ) {
    if (posture === "laptop" && attachment !== "cross-platform") throw new PhoneRequiredError()
    if (creating && posture === "phone" && attachment !== "platform") {
      throw new LocalPasskeyRequiredError()
    }
  }

  /** One PRF-reading assertion that also signs the setup message, checked against the route. */
  private async assertForRecovery(posture: DevicePosture, credentialIds?: string[]) {
    const challenge = await getSetupChallenge()
    const assertion = await this.ceremony.assert({
      rpId: this.rpId,
      challenge: new Uint8Array(challenge),
      credentialIds,
      hints: this.hintsFor(posture),
      ...(await this.salts()),
    })
    // Assertions carry no provider id; the creation record does, when this browser made the key.
    const known = await this.identityMap.get(assertion.credentialId)
    void recordPasskeyEnvironment({ aaguid: known?.prfAaguid, posture })
    this.checkRoute(posture, assertion.authenticatorAttachment, false)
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
   * Whether this browser can hand a ceremony to a phone. Asked by the screens on laptop posture
   * before the phone explainer; the ceremonies themselves never ask. Off under the e2e seam, whose
   * virtual authenticators report no hybrid transport.
   */
  async probePhoneReach(): Promise<PhoneReach> {
    if (!this.probeEnabled) return "unknown"
    return currentPhoneReach(this.posture())
  }

  /** Both candidate keys from one assertion. Refuses what no anchor could rescue. */
  private candidatesFrom(assertion: PasskeyAssertResult): RecoverPasskeyResult["candidates"] {
    if (assertion.backupEligible !== true) throw new DeviceBoundPasskeyError()
    const candidates = {
      first: deriveSafe(assertion.prfFirst),
      second: deriveSafe(assertion.prfSecond),
    }
    if (!candidates.first && !candidates.second) throw new NoPrfError()
    return candidates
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
      preferredSlot:
        record?.prfSlot ??
        (assertion.authenticatorAttachment ? slotFor(assertion.authenticatorAttachment) : "first"),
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

  /**
   * Install the cached key without a ceremony, once every check passes. Runs only while locked and
   * only when the wallet has injected a deriver and an account reader; one restore at a time.
   */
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
    const session = boundSession()
    const proof = await this.proveCache(cache, session)
    // A commit or a sign-out landed while this restore awaited: it owns the session now.
    if (this.epoch !== epoch) return
    if (proof.kind === "unknown") return
    if (proof.kind === "invalid") {
      await this.dropInvalidCache(cache, session, epoch)
      return
    }
    this.msk = proof.msk
    this.derivedKeys.clear()
    this.authProvider = this.buildProvider(hexBytes(proof.record.pubkey), cache.credentialId)
  }

  /**
   * Compare-and-remove under the session lock: the tuple goes only while the pointers still name
   * this tab's own session (none, for an unbound tab) and the cache is still the one this restore
   * read. A tuple another tab committed is that tab's, and the pointer guard settles it.
   */
  private dropInvalidCache(
    cache: CachedMsk,
    session: SessionBinding | null,
    epoch: number,
  ): Promise<void> {
    return withSessionLock(async () => {
      const now = readCachedMsk()
      if (this.epoch !== epoch || !pointersName(session) || !now || !sameCache(now, cache)) return
      if (
        session &&
        cache.storageId === session.storageId &&
        cache.credentialId === session.credentialId
      ) {
        clearActiveStorage()
        bindSession(null)
      } else {
        // A blob for another session, or one with no session at all: the blob goes, nothing else.
        clearCachedMsk()
      }
    })
  }

  /**
   * Whether the cache is this session's key for this browser's account. `unknown` is a check that
   * could not run (the wallet threw), which leaves the cache in place for the next attempt.
   */
  private async proveCache(
    cache: CachedMsk,
    session: SessionBinding | null,
  ): Promise<
    { kind: "valid"; msk: Fr; record: RecoveryMetadata } | { kind: "invalid" } | { kind: "unknown" }
  > {
    const { deriveAddress, readAccount } = this
    if (!deriveAddress || !readAccount) return { kind: "unknown" }
    if (
      !session ||
      session.storageId !== cache.storageId ||
      session.credentialId !== cache.credentialId
    ) {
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
    const hints = this.hintsFor(posture)
    updateStatus?.("Creating passkey…")
    const created = await this.ceremony.create({
      rpId: this.rpId,
      rpName: this.rpName,
      userName: accountName,
      authenticatorAttachment: posture === "laptop" ? "cross-platform" : "platform",
      hints,
      ...(await this.salts()),
    })
    void recordPasskeyEnvironment({ aaguid: created.aaguid, posture })
    this.checkRoute(posture, created.authenticatorAttachment, true)
    // Only the creation response carries the provider id; the chained assertion below does not.
    const unsupported = unsupportedProviderFor(created.aaguid, this.unsupportedProviders)
    if (unsupported) throw new UnsupportedProviderError(unsupported.name)
    const slot = slotFor(created.authenticatorAttachment!)

    let evidence = evidenceOf(created)
    let presigned: Presigned | undefined
    if (!isComplete(evidence, slot)) {
      // Some providers only return PRF on an assertion, some evaluate one salt at creation, and
      // some responses carry no readable flags. The assertion has to stand on its own: nothing
      // from the create result is kept. It signs the setup message, so the account's first batch
      // costs no further prompt.
      updateStatus?.("Reading key material…")
      const challenge = await getSetupChallenge()
      const chained = await this.ceremony.assert({
        rpId: this.rpId,
        challenge: new Uint8Array(challenge),
        credentialIds: [created.credentialId],
        hints,
        ...(await this.salts()),
      })
      this.checkRoute(posture, chained.authenticatorAttachment, true)
      evidence = evidenceOf(chained)
      presigned = { challenge, result: toSignResult(chained) }
    }

    if (evidence.backupEligible !== true) throw new DeviceBoundPasskeyError()
    const prfOutput = prfOf(evidence, slot)
    if (!prfOutput) {
      const other = slot === "first" ? evidence.prfSecond : evidence.prfFirst
      throw other ? new SingleSaltProviderError() : new NoPrfError()
    }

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
   * Nothing is held or pointed at until every value the switch needs exists. Under the session
   * lock, the key and the tab's binding move together, before anything touches the store, so every
   * write that follows lands under the new session whatever the store does. Then the pointers,
   * then the cache; a commit without a passkey (the demo seed) caches nothing and removes a passkey
   * session's cache and credential pointer. A blocked or full localStorage leaves the session in
   * memory only, and no partial tuple on disk.
   */
  async commitSecret(input: CommitSecretInput): Promise<void> {
    await this.commit(input)
  }

  /** `stillOwns`, checked under the lock, lets a ceremony that outlived its session write nothing. */
  private async commit(input: CommitSecretInput, stillOwns?: () => boolean): Promise<boolean> {
    const storageId = await storageIdFromSecret(new Uint8Array(input.secretKey.toBuffer()))
    const credentialId = this.providerCredential.get(input.authProvider)
    return withSessionLock(async () => {
      if (stillOwns && !stillOwns()) return false
      this.epoch++
      this.restoreSuppressed = false
      this.msk = input.secretKey
      this.authProvider = input.authProvider
      this.derivedKeys.clear()
      bindSession({ storageId, credentialId: credentialId ?? null })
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
    })
  }

  isUnlocked(): boolean {
    return this.msk !== undefined
  }

  /**
   * Warm-session unlock: re-derive the MSK from the session's passkey (one assertion), verify the
   * candidate against this browser's own record with `deriveAddress`, and commit it. The local
   * identity map + OPFS PXE store already hold the account, so — unlike /enter's cross-device
   * recovery — no L1 lookup or L2 re-register is needed; only the in-memory MSK was lost to the
   * refresh. Bound to this tab's session credential: a session with no record for it goes through
   * /enter, never to whichever root is newest on the device. No-op when already unlocked, and a
   * cache that proves out now costs no ceremony. A session that changed while the prompt was open
   * (a commit or sign-out here, a logout or account switch elsewhere) keeps the result out:
   * `SessionChangedError`, and whoever changed it owns the tab.
   */
  async unlock(deriveAddress: (msk: Fr) => Promise<string>): Promise<void> {
    await this.restoreFromCache()
    if (this.msk) return
    // Concurrent callers share one ceremony. The unlock gate, a `/link` claim and a re-tapped
    // button can all land within the same window, and a second passkey request while the first
    // is up is exactly what the browser rejects with "A request is already pending."
    this.unlocking ??= this.runUnlock(deriveAddress).finally(() => {
      this.unlocking = undefined
    })
    return this.unlocking
  }

  private async runUnlock(deriveAddress: (msk: Fr) => Promise<string>): Promise<void> {
    const session = boundSession()
    const epoch = this.epoch
    const credentialId = session?.credentialId
    const record = credentialId ? await this.identityMap.get(credentialId) : undefined
    if (!session || !credentialId || !record?.l2Address) throw new NoPasskeySessionError()
    const recovered = await this.recoverPasskey(credentialId)
    const msk = await selectRecoveredMsk(recovered, deriveAddress)
    const committed = await this.commit(
      { secretKey: msk, authProvider: recovered.authProvider },
      () => this.epoch === epoch && sameSession(boundSession(), session) && pointersName(session),
    )
    if (!committed) throw new SessionChangedError()
  }

  /**
   * One assertion reads both PRF slots and signs the setup message. Nothing is committed here: the
   * caller derives each candidate's address and lets an anchor pick (`selectRecoveredMsk`, or the
   * onboarding resolver on a fresh browser). A browser with no record for the credential takes a
   * second assertion to recover the public key.
   */
  async recoverPasskey(request?: string | RecoverPasskeyRequest): Promise<RecoverPasskeyResult> {
    const posture = this.posture()
    const asked = typeof request === "string" ? { credentialId: request } : request
    // A recorded root passkey is named to the authenticator, so the browser never asks the user
    // to pick one. The chooser (`discover`) and a fresh device (no record) leave the list open, so
    // the browser's sheet offers every passkey for the relying party.
    const rootId = asked?.discover
      ? undefined
      : asked?.credentialId ?? (await this.identityMap.getMskRoot())?.credentialId
    const { assertion, presigned } = await this.assertForRecovery(
      posture,
      rootId ? [rootId] : undefined,
    )
    const record = await this.rootRecord(assertion.credentialId)
    const candidates = this.candidatesFrom(assertion)

    let pubkey: Uint8Array
    if (record) {
      pubkey = new Uint8Array(Buffer.from(record.pubkey, "hex"))
    } else {
      // Fresh browser: one signature yields two candidate keys, a second one settles it.
      const second = await this.ceremony.assert({
        rpId: this.rpId,
        challenge: crypto.getRandomValues(new Uint8Array(32)),
        credentialIds: [assertion.credentialId],
        hints: this.hintsFor(posture),
      })
      this.checkRoute(posture, second.authenticatorAttachment, false)
      pubkey = await recoverPubkeyFromAssertions(assertion, second)
    }
    return this.recovered(assertion, candidates, pubkey, presigned, record)
  }

  /**
   * A passkey another origin of this RP created (the campaign funnel), identified by the hand-off:
   * one assertion reads both PRF slots and signs the setup message, and the hinted public key is
   * checked against that signature before anything is committed. A hint the signature does not
   * match throws, never selects a key. A record this browser already holds for the credential
   * counts the same as in `recoverPasskey`.
   */
  async adoptKnownPasskey(hint: {
    credentialId: string
    pubkeyHex: string
  }): Promise<RecoverPasskeyResult> {
    const posture = this.posture()
    const { assertion, presigned } = await this.assertForRecovery(posture, [hint.credentialId])
    const record = await this.rootRecord(assertion.credentialId)
    const candidates = this.candidatesFrom(assertion)
    const wanted = hint.pubkeyHex.toLowerCase().replace(/^0x/, "")
    if (!(await candidatePubkeys(assertion)).includes(wanted)) {
      throw new Error("The hand-off's passkey key does not match the passkey that signed")
    }
    const pubkey = new Uint8Array(Buffer.from(wanted, "hex"))
    return this.recovered(assertion, candidates, pubkey, presigned, record)
  }

  /**
   * A recovery result from material the campaign bridge left, with no ceremony: the candidates
   * the campaign evaluated, a provider for its passkey, and this browser's own record as the
   * first anchor when it has one. A record for the credential that names another key is the
   * rotated-credential refusal, the same as after a ceremony. The anchors decide, as always.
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
   * A recovery result from the key this session already holds (restored or freshly committed),
   * under the passkey it is bound to, when that passkey has a record here. One candidate, the
   * record's address as its anchor; nothing when locked or unbound.
   */
  async recoverFromCache(): Promise<RecoverPasskeyResult | undefined> {
    if (!this.msk) await this.restoreFromCache()
    const credentialId = boundSession()?.credentialId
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
   * A sign-out's fence, at once: the key is gone from memory and no cache restores it until the
   * next commit, so the tuple's removal can follow under the lock without a read slipping between.
   */
  lockOut(): void {
    this.clear()
    this.restoreSuppressed = true
  }
}
