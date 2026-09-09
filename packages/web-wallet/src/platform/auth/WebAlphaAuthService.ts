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
 * The MSK is held in memory only — there is no at-rest MSK on web. A cold session re-derives it
 * from the passkey (`recoverPasskey` → caller verifies the derived address → `commitSecret`), so
 * `getSecretKey()` returning `undefined` means "locked", exactly like mobile's pre-unlock state.
 */
export class WebAlphaAuthService implements AlphaAuthService {
  private readonly ceremony: PasskeyCeremony
  private readonly identityMap: WebPasskeyIdentityMap
  private readonly rpId: string
  private readonly rpName: string
  private readonly posture: () => DevicePosture
  private readonly laptopHints: readonly PasskeyHint[] | undefined
  private readonly unsupportedProviders: readonly UnsupportedProvider[] | undefined
  private readonly probeEnabled: boolean

  private msk?: Fr
  private authProvider?: AlphaAuthProvider
  private unlocking?: Promise<void>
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

  /** Nothing is held or pointed at until every value the switch needs exists. */
  async commitSecret(input: CommitSecretInput): Promise<void> {
    const storageId = await storageIdFromSecret(new Uint8Array(input.secretKey.toBuffer()))
    const credentialId = this.providerCredential.get(input.authProvider)
    this.msk = input.secretKey
    this.authProvider = input.authProvider
    this.derivedKeys.clear()
    setActiveStorageId(storageId)
    if (credentialId) setActiveCredentialId(credentialId)
  }

  isUnlocked(): boolean {
    return this.msk !== undefined
  }

  /**
   * Warm-session unlock: re-derive the MSK from the session's passkey (one assertion), verify the
   * candidate against this browser's own record with `deriveAddress`, and commit it. The local
   * identity map + OPFS PXE store already hold the account, so — unlike /enter's cross-device
   * recovery — no L1 lookup or L2 re-register is needed; only the in-memory MSK was lost to the
   * refresh. Bound to the active credential: a session with no record for it goes through /enter,
   * never to whichever root is newest on the device. No-op when already unlocked.
   */
  async unlock(deriveAddress: (msk: Fr) => Promise<string>): Promise<void> {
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
    const credentialId = getActiveCredentialId()
    const record = credentialId ? await this.identityMap.get(credentialId) : undefined
    if (!credentialId || !record?.l2Address) throw new NoPasskeySessionError()
    const recovered = await this.recoverPasskey(credentialId)
    const msk = await selectRecoveredMsk(recovered, deriveAddress)
    await this.commitSecret({ secretKey: msk, authProvider: recovered.authProvider })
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

  clear(): void {
    this.msk = undefined
    this.authProvider = undefined
    this.derivedKeys.clear()
  }
}
