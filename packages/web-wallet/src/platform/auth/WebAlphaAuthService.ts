import { Fr } from "@aztec/aztec.js/fields"
import { PASSKEY_RP_NAME } from "@obsidion/core/constants"
import type { SignInRoute } from "@obsidion/core/types"
import {
  DOMAIN_SEPARATORS,
  StoredAddressMismatchError,
  deriveKeyFromSecret,
  selectRecoveredMsk,
  type IStorageAdapter,
  type RecoveredCandidates,
} from "@obsidion/front-core"
import {
  BrowserPasskeyCeremony,
  DeviceBoundPasskeyError,
  type DevicePosture,
  NoPrfError,
  type PasskeyAssertResult,
  type PasskeyAttachment,
  type PasskeyCeremony,
  type PasskeyHint,
  type PhoneReach,
  type PrfCandidates,
  RotatedCredentialError,
  candidatePubkeys,
  candidatesFrom,
  currentDevicePosture,
  currentMisreportsCrossDevice,
  currentPhoneReach,
  impliedKeyTransports,
  isPhysicalOnly,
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
import { holdsAccountRecords } from "../storage/WebStorageAdapter"
import {
  type AlphaAuthProvider,
  type AlphaAuthService,
  type CommitSecretInput,
  type PrfSlot,
  type RecoverPasskeyResult,
  type RecoveryMetadata,
  WebAuthnAlphaAuthProvider,
  deriveMskFromPrfOutput,
} from "@obsidion/sdk"
import { PASSKEY_ENVIRONMENT_KEY } from "./passkeyEnvironmentKey"
import { NoPasskeySessionError, SessionChangedError } from "./sessionErrors"
import { type SigningSteering, makeWebauthnSignFn } from "./webauthnSigning"
import { type LocalMissCause, WebPasskeyIdentityMap } from "./WebPasskeyIdentityMap"

/** The package's PRF candidates as the field elements the wallet's anchors compare. */
const toFrCandidates = (prf: PrfCandidates): RecoverPasskeyResult["candidates"] => ({
  first: prf.first && deriveMskFromPrfOutput(prf.first),
  second: prf.second && deriveMskFromPrfOutput(prf.second),
})

/**
 * Which passkey a recovery ceremony asks for; `discover` leaves the browser's list open. `signal`
 * ends the assertion — sheet, queue and retries — wherever it is. `route` is which device the user
 * picked; a laptop request must carry one (the screens always pick), a phone ignores it.
 */
export type RecoverPasskeyRequest = {
  credentialId?: string
  discover?: boolean
  route?: SignInRoute
  signal?: AbortSignal
}

/** Which device answered and its class, kept beside a recovery result the plain result drops. */
export type Observation = { credentialId: string; attachment?: PasskeyAttachment }

/** A recovery result plus the observation the screens read to diagnose a miss. */
export type WebRecoverResult = RecoverPasskeyResult & { observed?: Observation }

/**
 * What a record-anchored mismatch means for the UI. `wrong-key` is a certain wrong key on this
 * computer — a `this-device` answer whose bound slot was evaluated and still did not derive the
 * recorded address; `not-reproduced` is the weaker "this attempt didn't open it", the copy a re-run
 * or another device may still fix.
 */
export type MismatchVerdict = "wrong-key" | "not-reproduced"

/** A `StoredAddressMismatchError` the wallet tagged with which verdict the screens should render. */
export const mismatchVerdictOf = (err: unknown): MismatchVerdict | undefined =>
  err instanceof StoredAddressMismatchError
    ? (err as { verdict?: MismatchVerdict }).verdict
    : undefined

/**
 * A recovery whose public key is still one of two. It carries what the anchors need to name the
 * master key, and `settle` finishes it: with the candidate the account confirmed, or with none,
 * which runs the second assertion — one `attempt` can end, sheet and retries included. Only a
 * settled result carries a signer.
 */
export type UnsettledRecovery = RecoveredCandidates & {
  credentialId: string
  /** The two keys the sign-in signature recovers to, as 64-byte `x||y` hex. Exactly one is the passkey's. */
  pubkeyCandidates: readonly string[]
  /** Which device answered the first assertion; a key-settling second one never overwrites it. */
  observed?: Observation
  settle: (pubkey?: string, attempt?: AbortSignal) => Promise<WebRecoverResult>
}

export type BeginRecoveryResult = WebRecoverResult | UnsettledRecovery

export const isUnsettled = (result: BeginRecoveryResult): result is UnsettledRecovery =>
  "settle" in result

/** The assertion succeeded, but the hinted key is not one its signature recovers to, or not this browser's record's. */
export class HintedKeyMismatchError extends Error {
  constructor() {
    super("The hinted passkey key does not match the passkey that signed")
    this.name = "HintedKeyMismatchError"
  }
}

const randomChallenge = () => Buffer.from(crypto.getRandomValues(new Uint8Array(32)))

/** The stored account as a restore compares it: who signs for it and where it lives. */
export type StoredAccountSnapshot =
  | { kind: "webauthn"; credentialId: string; pubkey: string; address: string }
  | { kind: "other" }

/**
 * Puts a pointer pair back after a write that could not complete. Clearing is the fallback and the
 * answer for a tab that held no session: a removal frees space rather than needing it, and half a
 * session on disk is worse than none.
 */
function restorePointers(held: { storageId: string | null; credentialId: string | null }): void {
  try {
    if (!held.storageId) return clearActiveStorage()
    // Only what actually moved is written back: the key the store just refused is usually the one
    // that never changed, and rewriting it would fail the restore for nothing.
    if (getActiveStorageId() !== held.storageId) setActiveStorageId(held.storageId)
    if (getActiveCredentialId() === held.credentialId) return
    if (held.credentialId) setActiveCredentialId(held.credentialId)
    else clearActiveCredentialId()
  } catch {
    clearActiveStorage()
  }
}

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
  /** Whether the browser labels a cross-device answer as its own; tests fix it, production reads
   * the user agent. */
  misreportsCrossDevice?: () => boolean
  /** Steering for laptop ceremonies; `null` sends none (the e2e build's virtual authenticators). */
  laptopHints?: readonly PasskeyHint[] | null
  /** Provider ids admitted beyond the measured set; only the e2e build passes any. */
  extraProviders?: readonly string[]
}

/**
 * Browser `AlphaAuthService`: passkey signing + PRF-derived MSK.
 *
 * The ceremony sequence and every rule in it (which device may answer, which slot binds, the
 * backup, PRF and provider gates) come from `@obsidion/passkey-web`; this service adds what only
 * the wallet knows: its record of the credential, the anchors and the cache.
 *
 * The MSK is held in memory and, once committed with its passkey, cached in the clear in this
 * origin's local storage beside the session pointers (an accepted risk: anyone with the browser
 * profile reads it). A cold session restores it from that cache without a ceremony, but only after
 * the key is proved against the stored account: the wallet injects an address deriver and an
 * account reader, and the cached key must re-derive the storage id, derive the recorded address,
 * and match the stored account's passkey. A cache that fails a check is removed with the pointers
 * and the service stays locked; a check the wallet cannot run yet leaves the cache for the next
 * read. Locked, the session re-derives from the passkey (`beginRecovery` → the caller settles the
 * key, then verifies the address it derives with it → `commitSecret`). `getSecretKey()` returning
 * `undefined` means "locked".
 * Sign-out removes the cache with the pointers.
 */
export class WebAlphaAuthService implements AlphaAuthService {
  private readonly ceremony: PasskeyCeremony
  private readonly identityMap: WebPasskeyIdentityMap
  readonly rpId: string
  private readonly rpName: string
  private readonly posture: () => DevicePosture
  private readonly misreportsCrossDevice: () => boolean
  private readonly laptopHints: readonly PasskeyHint[] | null | undefined
  private readonly extraProviders: readonly string[] | undefined
  private readonly probeEnabled: boolean

  private msk?: Fr
  private authProvider?: AlphaAuthProvider
  /** The in-flight unlock and what it is for: a later call joins only when the route matches and the
   *  owner's signal is still live, otherwise it starts its own. */
  private unlocking?: { promise: Promise<void>; signal?: AbortSignal; route?: SignInRoute }
  private restoring?: Promise<void>
  /** Set by a sign-out's fence: no restore until the next commit, whatever the store still holds. */
  private restoreSuppressed = false
  /** Advances on every commit and clear, so a restore that awaited across one installs nothing. */
  private epoch = 0
  /** Set once a commit moves the session under record stores loaded for another account. */
  private staleRecords = false
  private deriveAddress?: (msk: Fr, pubkeyHex: string) => Promise<string>
  private readAccount?: () => Promise<StoredAccountSnapshot | null>
  private readonly derivedKeys = new Map<string, Uint8Array>()

  constructor(options: WebAlphaAuthServiceOptions) {
    this.ceremony = options.ceremony ?? new BrowserPasskeyCeremony()
    this.identityMap = new WebPasskeyIdentityMap(options.storage, options.rpId)
    this.rpId = options.rpId
    this.rpName = options.rpName ?? PASSKEY_RP_NAME
    this.posture = options.posture ?? currentDevicePosture
    this.misreportsCrossDevice = options.misreportsCrossDevice ?? currentMisreportsCrossDevice
    this.laptopHints = options.laptopHints
    this.extraProviders = options.extraProviders
    this.probeEnabled = options.laptopHints !== null
  }

  /**
   * The UI hints for a picked route: a security key is named so a manager's extension stands aside,
   * the other routes let `signInHintsFor` steer. A configuration that sends no hints (the browser
   * tests) keeps sending none, whatever the route. Creation uses the same mapping.
   */
  private laptopHintsForRoute(route?: SignInRoute): readonly PasskeyHint[] | null | undefined {
    if (this.laptopHints === null) return null
    return route === "security-key" ? ["security-key"] : undefined
  }

  /** Credential behind each provider, persisted as the session's passkey only once its MSK commits. */
  private readonly providerCredential = new WeakMap<AlphaAuthProvider, string>()

  /** A `this-device` sign-in that missed, by credential, until a success clears it or the tab closes. */
  private readonly localMisses = new Map<string, LocalMissCause>()

  /**
   * What this session's assertions implied about each credential's authenticator: a hardware
   * key's physical transports, or `refused` after the browser turned down a request steered by
   * that inference. Persisted beside the record where the record has no creation list.
   */
  private readonly implied = new Map<string, readonly string[] | "refused">()

  /**
   * Learn from any assertion this credential answered; a key's transports are offered to the
   * record. Never awaited by a ceremony: a slow or refused write costs the hint, not the sign-in.
   */
  private async learn(evidence: {
    credentialId: string
    authenticatorAttachment?: PasskeyAttachment
    backupEligible?: boolean
  }): Promise<void> {
    const transports = impliedKeyTransports(evidence)
    if (!transports) return
    this.implied.set(evidence.credentialId, transports)
    await this.identityMap
      .setInferredTransports(evidence.credentialId, transports)
      .catch((err) => console.warn("passkey transports not recorded", err))
  }

  /**
   * Steering for a signature. A creation list decides by itself: a hardware key's is sent, a
   * synced passkey's sends nothing so the local copy can answer. Without one, what this browser
   * inferred is sent, unless the browser refused it.
   */
  private steeringFor(credentialId: string): SigningSteering {
    return {
      transports: async () => {
        const record = await this.identityMap.get(credentialId)
        if (record?.transports) {
          return isPhysicalOnly(record.transports)
            ? { transports: record.transports, inferred: false }
            : undefined
        }
        const implied = this.implied.get(credentialId)
        if (implied === "refused") return undefined
        const transports = record?.inferredTransports ?? implied
        return transports ? { transports, inferred: true } : undefined
      },
      learned: (assertion) => void this.learn(assertion),
      refused: () => {
        this.implied.set(credentialId, "refused")
        void this.identityMap
          .setInferredTransports(credentialId, undefined)
          .catch((err) => console.warn("passkey transports not cleared", err))
      },
    }
  }

  /** The wallet's address derivation from a master key and a signing key; a cache restore proves the key with it. */
  setAddressDeriver(derive: (msk: Fr, pubkeyHex: string) => Promise<string>): void {
    this.deriveAddress = derive
  }

  /** The stored account's signer and address; a cache restore checks the key against it. */
  setAccountReader(read: () => Promise<StoredAccountSnapshot | null>): void {
    this.readAccount = read
  }

  /** A signing provider for a known passkey; no ceremony, so its first signature costs a prompt. */
  providerFor(passkey: { credentialId: string; pubkeyHex: string }): AlphaAuthProvider {
    return this.buildProvider(hexBytes(passkey.pubkeyHex), passkey.credentialId)
  }

  /**
   * One PRF-reading assertion over `challenge`, on the device the user picked. A laptop must name a
   * route — the screens always pick — and `this-device` is the only one that admits the browser's
   * own copy; the others send today's cross-device steering. A phone ignores the route. `signal` can
   * end it.
   */
  private async assertForRecovery(
    posture: DevicePosture,
    challenge: Buffer,
    credentialIds?: string[],
    transports?: readonly string[],
    signal?: AbortSignal,
    route?: SignInRoute,
  ): Promise<PasskeyAssertResult> {
    if (posture === "laptop" && !route) throw new Error("a laptop sign-in needs a route")
    const localAllowed = posture === "laptop" && route === "this-device"
    return runPasskeyAssertion(this.ceremony, {
      posture,
      rpId: this.rpId,
      challenge: new Uint8Array(challenge),
      credentialIds,
      transports,
      laptopHints: this.laptopHintsForRoute(route),
      misreportsCrossDevice: this.misreportsCrossDevice(),
      localAllowed,
      ...(signal ? { signal } : {}),
      observe: async ({ result }) => {
        void this.learn(result)
        // Assertions carry no provider id; the creation record does, when this browser made the
        // key. The record waits on Client Hints and never holds the ceremony.
        const known = await this.identityMap.get(result.credentialId)
        void recordPasskeyEnvironment(
          { aaguid: known?.prfAaguid, posture },
          PASSKEY_ENVIRONMENT_KEY,
        )
      },
    })
  }

  /** Which device answered and its class, for a screen diagnosing a miss. */
  private observationOf(assertion: PasskeyAssertResult): Observation {
    return { credentialId: assertion.credentialId, attachment: assertion.authenticatorAttachment }
  }

  /**
   * Remember, or clear, that a `this-device` sign-in for this credential missed, so the picker can
   * suggest the phone next time. `owns` is the operation-ownership predicate: it is asked before the
   * in-session write and again under the map lock, so an attempt that ended late cannot restore
   * advice a newer success already cleared. Advisory — a storage failure costs the hint, not the
   * sign-in.
   */
  async markLocalMiss(
    credentialId: string,
    cause: LocalMissCause,
    owns?: () => boolean,
  ): Promise<void> {
    if (owns && !owns()) return
    this.localMisses.set(credentialId, cause)
    await this.identityMap
      .setLocalRouteMissed(credentialId, cause, owns)
      .catch((err) => console.warn("local-route miss not recorded", err))
  }

  async clearLocalMiss(credentialId: string, owns?: () => boolean): Promise<void> {
    if (owns && !owns()) return
    this.localMisses.delete(credentialId)
    await this.identityMap
      .setLocalRouteMissed(credentialId, undefined, owns)
      .catch((err) => console.warn("local-route miss not cleared", err))
  }

  /**
   * Which route to pre-select on the laptop picker, from what the wallet knows about the credential,
   * in the same precedence signing steers by: a hardware key (creation list or this browser's
   * inference physical-only) → the security key; else a diagnosed miss → the phone; else this
   * computer. A synced creation list vetoes an inference, as `steeringFor` does. Phones get none.
   */
  async suggestedRoute(credentialId?: string): Promise<SignInRoute | undefined> {
    if (this.posture() !== "laptop") return undefined
    if (!credentialId) return "this-device"
    const record = await this.identityMap.get(credentialId)
    if (record?.transports) {
      if (isPhysicalOnly(record.transports)) return "security-key"
    } else {
      const implied = this.implied.get(credentialId)
      const inferred = record?.inferredTransports ?? (implied === "refused" ? undefined : implied)
      if (implied !== "refused" && inferred && isPhysicalOnly(inferred)) return "security-key"
    }
    if (record?.localRouteFailedCause || this.localMisses.has(credentialId)) return "phone"
    return "this-device"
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

  private recovered(
    assertion: PasskeyAssertResult,
    candidates: RecoverPasskeyResult["candidates"],
    pubkey: Uint8Array,
    record: RecoveryMetadata | undefined,
  ): WebRecoverResult {
    return {
      authProvider: this.buildProvider(pubkey, assertion.credentialId),
      credentialId: assertion.credentialId,
      pubkey: Buffer.from(pubkey).toString("hex"),
      candidates,
      preferredSlot: preferredSlot(assertion.authenticatorAttachment, record?.prfSlot),
      hasPersistedSlot: record?.prfSlot !== undefined,
      candidateSource: "webauthn",
      expectedAddress: record?.l2Address,
      authenticatorType: record?.authenticatorType ?? "platform",
      // The device that answered, which the result otherwise drops; a screen reads it to diagnose a
      // miss. On a settled key it names the first assertion, never the salt-free second one.
      observed: this.observationOf(assertion),
    }
  }

  private buildProvider(pubkey: Uint8Array, credentialId: string): WebAuthnAlphaAuthProvider {
    const buf = Buffer.from(pubkey)
    const sign = makeWebauthnSignFn(
      this.ceremony,
      this.rpId,
      credentialId,
      pubkey,
      this.steeringFor(credentialId),
    )
    const provider = new WebAuthnAlphaAuthProvider(buf.subarray(0, 32), buf.subarray(32, 64), sign)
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
   * Drop a cache that failed its proof. When the failed tuple names the active session
   * the whole session goes (the account it points at is not this key's); otherwise only the blob
   * goes. One tab per origin, so a plain removal is enough — no cross-tab compare-and-remove.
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
   * Whether the cache is this session's key for this browser's account. `unknown` is a check that
   * could not run (the wallet threw), which leaves the cache in place for the next attempt.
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
      derived = await deriveAddress(msk, record.pubkey)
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
    opts?: { mode?: "combined" | "platform" | "security-key"; route?: SignInRoute },
  ): Promise<{
    authProvider: AlphaAuthProvider
    credentialId: string
    pubkey: string
    secretKey: Fr
    prfSlot?: PrfSlot
    prfAaguid?: string
    authenticatorType?: "platform" | "security-key"
    transports?: readonly string[]
  }> {
    const posture = this.posture()
    updateStatus?.("Creating passkey…")
    // `securityKey` from the driver is deliberately not persisted: every record this wallet writes
    // says "platform". Storing the real class turns on front-core's no-anchor commit branch and the
    // no-backup acknowledgement, which land together with the screen that warns the user.
    const { created, slot, prfOutput } = await runPasskeyCreation(this.ceremony, {
      posture,
      rpId: this.rpId,
      rpName: this.rpName,
      userName: accountName,
      laptopHints: this.laptopHintsForRoute(opts?.route),
      extraProviders: this.extraProviders,
      misreportsCrossDevice: this.misreportsCrossDevice(),
      challengeForChained: async () => {
        updateStatus?.("Reading key material…")
        return new Uint8Array(randomChallenge())
      },
      observe: ({ phase, result }) => {
        // Only the creation response carries the provider id and the route as the browser reported
        // it; a chained assertion must not overwrite them. The record waits on Client Hints and
        // never holds the ceremony.
        if (phase === "created") {
          void recordPasskeyEnvironment(
            {
              aaguid: result.aaguid,
              created: {
                attachment: result.authenticatorAttachment,
                transports: result.transports,
              },
              posture,
            },
            PASSKEY_ENVIRONMENT_KEY,
          )
        }
      },
    })
    const secretKey = deriveMskFromPrfOutput(prfOutput)
    const authProvider = this.buildProvider(created.pubkey, created.credentialId)

    return {
      authProvider,
      credentialId: created.credentialId,
      pubkey: Buffer.from(created.pubkey).toString("hex"),
      secretKey,
      prfSlot: slot,
      prfAaguid: created.aaguid,
      authenticatorType: "platform",
      transports: created.transports,
    }
  }

  /** The credential this origin derives its wallet key from, if one was recorded. */
  async rootCredentialId(): Promise<string | undefined> {
    return (await this.identityMap.getMskRoot())?.credentialId
  }

  /** `stillOwns` is checked under the map's lock, so a cancel that landed while waiting writes nothing. */
  async recordRecoveryMetadata(meta: RecoveryMetadata, stillOwns?: () => boolean): Promise<void> {
    await this.identityMap.upsert(meta, stillOwns)
    // A miss marked before any record existed lived only in the session map; now the record exists,
    // persist it so the picker still suggests the phone after a reload. Its own step, before the
    // transports early-return below.
    const miss = this.localMisses.get(meta.credentialId)
    if (miss) {
      await this.identityMap
        .setLocalRouteMissed(meta.credentialId, miss, stillOwns)
        .catch((err) => console.warn("local-route miss not recorded", err))
    }
    const implied = this.implied.get(meta.credentialId)
    if (!implied || implied === "refused") return
    await this.identityMap
      .setInferredTransports(meta.credentialId, implied)
      .catch((err) => console.warn("passkey transports not recorded", err))
  }

  /**
   * Nothing is held or pointed at until every value the switch needs exists. The pointers go down
   * first, so every write that follows lands under the new session, and the key is installed only
   * once they are there. A store that refuses them refuses everything, so that throws and the
   * previous session stands. The cached key is the one part that may be missing and still leave a
   * usable session: without it a reload asks for the passkey, which the wallet already knows how
   * to do. A commit without a passkey (the demo seed) caches nothing and removes a passkey
   * session's cache and credential pointer. False, with nothing written, when `stillOwns` says the
   * caller's operation ended while the storage id was being derived.
   */
  commitSecret(input: CommitSecretInput): Promise<void>
  commitSecret(input: CommitSecretInput, stillOwns: () => boolean): Promise<boolean>
  async commitSecret(input: CommitSecretInput, stillOwns?: () => boolean): Promise<boolean | void> {
    return this.commit(input, stillOwns)
  }

  /**
   * Whether this session's key is on disk. False after a commit whose cache write was refused: the
   * session is usable in this tab, and the next reload will ask for the passkey.
   */
  keyCached(): boolean {
    const id = getActiveStorageId()
    return id !== null && readCachedMsk()?.storageId === id
  }

  /**
   * Whether this page's record stores may still hold another account's records: a commit moved
   * the session away from an active one, or onto an account this browser already held records
   * for. The stores load once per page, so only a reload clears it.
   */
  recordsStale(): boolean {
    return this.staleRecords
  }

  /** `stillOwns` lets a ceremony that outlived its session (a commit or clear landed while its
   * prompt was open) write nothing. The writes are synchronous, so one tab needs no lock. */
  private async commit(input: CommitSecretInput, stillOwns?: () => boolean): Promise<boolean> {
    const storageId = await storageIdFromSecret(new Uint8Array(input.secretKey.toBuffer()))
    const credentialId = this.providerCredential.get(input.authProvider)
    if (stillOwns && !stillOwns()) return false
    // The pointers are a few dozen bytes and they belong together: a namespace beside another
    // session's credential is exactly the drift this guards against. A store that refuses either
    // one refuses everything, so nothing is installed, what was there is put back, and the caller
    // hears about it.
    const held = { storageId: getActiveStorageId(), credentialId: getActiveCredentialId() }
    // Read before anything is written under the new account, which the sign-in does right after.
    const leavesStale =
      held.storageId !== storageId && (held.storageId !== null || holdsAccountRecords(storageId))
    try {
      setActiveStorageId(storageId)
      if (credentialId) setActiveCredentialId(credentialId)
      else clearActiveCredentialId()
    } catch (err) {
      restorePointers(held)
      throw err
    }

    if (leavesStale) this.staleRecords = true
    this.epoch++
    this.restoreSuppressed = false
    this.msk = input.secretKey
    this.authProvider = input.authProvider
    this.derivedKeys.clear()

    try {
      if (credentialId) {
        writeCachedMsk({ v: 1, storageId, credentialId, msk: input.secretKey.toString() })
      } else {
        clearCachedMsk()
      }
    } catch (err) {
      // The cache is the large write and the one a full store refuses. Losing it costs a passkey
      // prompt on the next reload, not the session: the pointers stay, so this account's namespace
      // and credential are still what the tab reads and writes. An older session's key must not be
      // left sitting there, though — it belongs to nobody now.
      try {
        clearCachedMsk()
      } catch {
        // A store refusing removals as well leaves the stale blob; the next commit overwrites it.
      }
      console.warn("key not cached; this browser will ask for the passkey on the next load", err)
    }
    return true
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
  async unlock(
    deriveAddress: (msk: Fr, pubkeyHex: string) => Promise<string>,
    options?: { route?: SignInRoute; signal?: AbortSignal },
  ): Promise<void> {
    await this.restoreFromCache()
    if (this.msk) return
    // Concurrent callers share one ceremony. The unlock gate, a `/link` claim and a re-tapped
    // button can all land within the same window, and a second passkey request while the first is up
    // is exactly what the browser rejects with "A request is already pending." A later call joins
    // only when the flight's route matches and its owner's signal is still live; a different route,
    // or an owner that has gone away, starts its own.
    const { route, signal } = options ?? {}
    const current = this.unlocking
    if (current && current.route === route && !current.signal?.aborted) return current.promise
    const flight: { promise: Promise<void>; signal?: AbortSignal; route?: SignInRoute } = {
      signal,
      route,
      promise: undefined as unknown as Promise<void>,
    }
    flight.promise = this.runUnlock(deriveAddress, route, signal).finally(() => {
      if (this.unlocking === flight) this.unlocking = undefined
    })
    this.unlocking = flight
    return flight.promise
  }

  private async runUnlock(
    deriveAddress: (msk: Fr, pubkeyHex: string) => Promise<string>,
    route?: SignInRoute,
    signal?: AbortSignal,
  ): Promise<void> {
    const storageId = getActiveStorageId()
    const credentialId = getActiveCredentialId()
    const epoch = this.epoch
    const record = credentialId ? await this.identityMap.get(credentialId) : undefined
    if (!storageId || !credentialId || !record?.l2Address) throw new NoPasskeySessionError()
    const stillOwns = () => this.epoch === epoch && !signal?.aborted
    signal?.throwIfAborted()
    const recovered = await this.recoverPasskey({ credentialId, route, signal })
    let msk: Fr
    try {
      msk = await selectRecoveredMsk(recovered, (candidate) =>
        deriveAddress(candidate, recovered.pubkey),
      )
    } catch (err) {
      throw await this.tagRecordMismatch(err, recovered, route, credentialId, stillOwns)
    }
    signal?.throwIfAborted()
    const committed = await this.commit(
      { secretKey: msk, authProvider: recovered.authProvider },
      stillOwns,
    )
    if (!committed) throw new SessionChangedError()
    // The commit anchored this credential on this computer, so a stored local miss is stale. The
    // commit advanced the epoch that `stillOwns` reads, so the clear is unconditional: a confirmed
    // success owns the session.
    if (route === "this-device") await this.clearLocalMiss(credentialId)
  }

  /**
   * A mismatch against a record we hold: decide whether it is a certain wrong key on this computer
   * or the weaker "not reproduced here", record the certain case, and tag the error so the screen
   * renders the right card. Any other error passes through untouched.
   */
  private async tagRecordMismatch(
    err: unknown,
    recovered: WebRecoverResult,
    route: SignInRoute | undefined,
    credentialId: string,
    owns: () => boolean,
  ): Promise<unknown> {
    if (!(err instanceof StoredAddressMismatchError)) return err
    const attachment = recovered.observed?.attachment
    const answeredLocally =
      route === "this-device" && (attachment === "platform" || attachment === undefined)
    // A one-slot answer that never evaluated the record's bound slot is not proof of a wrong key:
    // `selectRecoveredMsk` skips an absent candidate and throws the same mismatch.
    const boundSlotEvaluated =
      recovered.hasPersistedSlot && recovered.candidates[recovered.preferredSlot] !== undefined
    const verdict: MismatchVerdict =
      answeredLocally && boundSlotEvaluated ? "wrong-key" : "not-reproduced"
    if (verdict === "wrong-key") await this.markLocalMiss(credentialId, "wrong-key", owns)
    return Object.assign(err, { verdict })
  }

  /**
   * A ceremony-time refusal (no PRF, device-bound) on the this-device route is a local miss the
   * picker should remember; every early refusal carries the observation so the screen can diagnose
   * it. Only a local answer records — another device's refusal is not this computer's fault.
   */
  private async tagEarlyLocalMiss(
    err: unknown,
    assertion: PasskeyAssertResult,
    posture: DevicePosture,
    route: SignInRoute | undefined,
    signal: AbortSignal | undefined,
  ): Promise<unknown> {
    const observed = this.observationOf(assertion)
    const attachment = assertion.authenticatorAttachment
    const answeredLocally =
      posture === "laptop" &&
      route === "this-device" &&
      (attachment === "platform" || attachment === undefined)
    if (answeredLocally) {
      const cause: LocalMissCause | undefined =
        err instanceof NoPrfError
          ? "no-prf"
          : err instanceof DeviceBoundPasskeyError
            ? "device-bound"
            : undefined
      if (cause) await this.markLocalMiss(assertion.credentialId, cause, () => !signal?.aborted)
    }
    return typeof err === "object" && err ? Object.assign(err, { observed }) : err
  }

  /**
   * One assertion reads both PRF slots. Nothing is committed here: the caller derives each
   * candidate's address and lets an anchor pick (`selectRecoveredMsk`, or the onboarding resolver
   * on a fresh browser). This browser's own record is checked before the package's gates: a rotated
   * credential is refused whatever its assertion carried.
   *
   * With a record for the credential the result is settled: the record names the key. With no
   * record the result is unsettled: the signature recovers to two keys, and `settle` takes the one
   * a caller can name (a record elsewhere, the L1 account's installed key) or runs a second
   * assertion over another random challenge, which only one of the two keys can also have signed.
   */
  async beginRecovery(request?: string | RecoverPasskeyRequest): Promise<BeginRecoveryResult> {
    const posture = this.posture()
    const asked = typeof request === "string" ? { credentialId: request } : request
    // A recorded root passkey is named to the authenticator, so the browser never asks the user
    // to pick one. A discoverable request, and a fresh device (no record), leave the list open, so
    // the browser's sheet offers every passkey for the relying party.
    const rootId = asked?.discover
      ? undefined
      : asked?.credentialId ?? (await this.identityMap.getMskRoot())?.credentialId
    // The record for that credential, when this browser holds one: what it says about reaching the
    // authenticator is what steers the sheet. A credential this browser never saw sends nothing.
    const known = rootId ? await this.identityMap.get(rootId) : undefined
    const assertion = await this.assertForRecovery(
      posture,
      randomChallenge(),
      rootId ? [rootId] : undefined,
      known?.transports,
      asked?.signal,
      asked?.route,
    )
    const record = await this.rootRecord(assertion.credentialId)
    // The sheet was held to the recorded credential; an answer from any other is not the session's.
    if (known && !record)
      throw new Error("The passkey that answered is not the one this browser asked for")
    let candidates: RecoverPasskeyResult["candidates"]
    try {
      candidates = toFrCandidates(candidatesFrom(assertion))
    } catch (err) {
      // A total-PRF or device-bound refusal on the this-device route is a local miss to remember;
      // either way the observation rides the error so the screen can diagnose it.
      throw await this.tagEarlyLocalMiss(err, assertion, posture, asked?.route, asked?.signal)
    }

    const pubkeyCandidates = await candidatePubkeys(assertion)
    if (record) {
      // A record whose key the signature cannot have come from is another credential's.
      if (!pubkeyCandidates.includes(record.pubkey.toLowerCase()))
        throw new RotatedCredentialError()
      return this.recovered(assertion, candidates, hexBytes(record.pubkey), record)
    }

    return {
      candidates,
      preferredSlot: preferredSlot(assertion.authenticatorAttachment, undefined),
      expectedAddress: undefined,
      candidateSource: "webauthn",
      authenticatorType: "platform",
      credentialId: assertion.credentialId,
      pubkeyCandidates,
      observed: this.observationOf(assertion),
      settle: async (pubkey?: string, attempt?: AbortSignal) => {
        if (pubkey !== undefined) {
          const wanted = pubkey.toLowerCase().replace(/^0x/, "")
          if (!pubkeyCandidates.includes(wanted)) {
            throw new Error("That key is not a candidate of this sign-in's signature")
          }
          return this.recovered(assertion, candidates, hexBytes(wanted), undefined)
        }
        // The second assertion signs another random challenge, so the two signatures share exactly
        // one recovered key. It sends no salts and is deliberately left unsteered and unchecked: a
        // laptop holding a synced copy answers it on the spot, where demanding the phone a second
        // time refuses an answer that was never going to be wrong.
        const second = await this.ceremony.assert({
          rpId: this.rpId,
          challenge: new Uint8Array(randomChallenge()),
          credentialIds: [assertion.credentialId],
          ...(attempt ? { signal: attempt } : {}),
        })
        const recoveredKey = await recoverPubkeyFromAssertions(assertion, second)
        return this.recovered(assertion, candidates, recoveredKey, undefined)
      },
    }
  }

  /** `beginRecovery`, settled by the second assertion when the key is not known. */
  async recoverPasskey(request?: string | RecoverPasskeyRequest): Promise<WebRecoverResult> {
    const begun = await this.beginRecovery(request)
    return isUnsettled(begun) ? begun.settle() : begun
  }

  /**
   * A passkey another origin of this RP created (the campaign funnel), identified by the hand-off:
   * one assertion reads both PRF slots, and the hinted public key is checked against its signature
   * before anything is committed. A hint the signature does not match throws, never selects a key.
   * A record this browser already holds for the credential counts the same as in `beginRecovery`.
   */
  async adoptKnownPasskey(hint: {
    credentialId: string
    pubkeyHex: string
    route?: SignInRoute
    signal?: AbortSignal
  }): Promise<WebRecoverResult> {
    const posture = this.posture()
    const assertion = await this.assertForRecovery(
      posture,
      randomChallenge(),
      [hint.credentialId],
      undefined,
      hint.signal,
      hint.route,
    )
    const record = await this.rootRecord(assertion.credentialId)
    const candidates = toFrCandidates(candidatesFrom(assertion))
    const wanted = hint.pubkeyHex.toLowerCase().replace(/^0x/, "")
    if (!(await candidatePubkeys(assertion)).includes(wanted)) throw new HintedKeyMismatchError()
    // This browser's own record for the credential outranks the hint.
    if (record && !sameHex(record.pubkey, wanted)) throw new HintedKeyMismatchError()
    const pubkey = new Uint8Array(Buffer.from(wanted, "hex"))
    return this.recovered(assertion, candidates, pubkey, record)
  }

  /**
   * A recovery result from material the campaign bridge left, with no ceremony: the candidates
   * the campaign evaluated, a provider for its passkey, the creation transports the material
   * carried, and this browser's own record as the first anchor when it has one. A record for the
   * credential that names another key is the rotated-credential refusal, the same as after a
   * ceremony. The anchors decide, as always.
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
      ...(material.transports ? { transports: material.transports } : {}),
    }
  }

  /**
   * A recovery result from the key this session already holds (restored or freshly committed),
   * under the passkey it is bound to, when that passkey has a record here. One candidate, the
   * record's address as its anchor; nothing when locked or unbound.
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
   * A sign-out's fence, at once: the key is gone from memory and no cache restores it until the
   * next commit, so the tuple's removal can follow under the lock without a read slipping between.
   */
  lockOut(): void {
    this.clear()
    this.restoreSuppressed = true
  }
}
