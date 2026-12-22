import { Fr } from "@aztec-labs/aztec.js/fields"
import { PASSKEY_RP_NAME } from "@obsidion/core/constants"
import type { SignInRoute } from "@obsidion/core/types"
import { bestEffort, isPasskeyRefusal } from "@obsidion/core/errors"
import {
  DOMAIN_SEPARATORS,
  answeringKey,
  candidateCredentialIds,
  deriveKeyFromSecret,
  envelopeSlot,
  selectRecoveredMsk,
  type Database,
  type AccountPasskeys,
  type BeginRecoveryResult,
  isUnsettled,
  judgedMismatch,
  type MismatchVerdict,
  type Observation,
  type RecoverResult,
  type SignInAuth,
  type SignupAuth,
  type UnsettledRecovery,
  type WebAuthnData,
  type Write,
  WalletError,
  type SigningReport,
  type StoredRecoveryMetadata,
  within,
} from "@obsidion/front-core"
import {
  appleRefusedHere,
  type BackupAddChoice,
  type CeremonyObserver,
  type DevicePosture,
  LAPTOP_LOCAL_HINTS,
  type LaptopCreation,
  type ExistingBackupPasskey,
  type PasskeyAssertResult,
  type PasskeyAttachment,
  type PasskeyCeremony,
  type PasskeyHint,
  type PasskeyRequestScope,
  type PhoneReach,
  type PrfCandidates,
  type SignUpChoice,
  type UserAgentInfo,
  appleKeyAtCreation,
  bytesToBase64Url,
  candidatePubkeys,
  candidatesFrom,
  currentDevicePosture,
  currentLaptopCreation,
  currentMisreportsCrossDevice,
  currentTrustsAttachmentLabel,
  currentPhoneReach,
  impliedKeyTransports,
  isPasskeyCancelled,
  isPhysicalOnly,
  preferredSlot,
  recordPasskeyEnvironment,
  type PasskeyEnvironmentStore,
  recoverPubkeyFromAssertions,
  runPasskeyAssertion,
  runPasskeyCreation,
  decodeUserHandle,
  withoutManager,
} from "@obsidion/passkey-web"
import type { Address } from "viem"
import {
  type BackupSignInAnalytics,
  type BackupSignInFacts,
  type BackupSignInRoute,
  noteBackupSignIn,
} from "../../telemetry/backupSignIn"
import type { BackupCreation, BackupCreationDriver, ExistingBackupDriver } from "./backupCreation"
import { openBackupEnvelope } from "./backupEnvelope"
import {
  NO_SESSION,
  cachedMsk,
  clearCachedMsk,
  storageIdFromSecret,
  tupleOf,
  writeSessionTuple,
  type CachedMsk,
  type SessionLock,
} from "../storage/activeStorage"
import { writeDeviceKeys, type Device } from "../storage/deviceKeys"
import { holdsAccountRecords } from "../storage/WebStorageAdapter"
import {
  type AlphaAuthProvider,
  type CommitSecretInput,
  type FeePayerEntry,
  type PrfSlot,
  type RecoverPasskeyResult,
  type RecoveryMetadata,
  WebAuthnAlphaAuthProvider,
  deriveMskFromPrfOutput,
} from "@obsidion/sdk"
import { userAgentInfoSoon } from "../userAgent"
import { countingLocalRefusals } from "./localRefusals"
import { type RetiredSession, findRetiredSession } from "./retiredSession"
import { scopeOfStatus } from "./passkeyAttemptScope"
import { type SigningPasskeys, type SigningSteering, makeWebauthnSignFn } from "./webauthnSigning"
import { type PasskeyAnswer, WebPasskeyIdentityMap, opensWallet } from "./WebPasskeyIdentityMap"

const toFrCandidates = (prf: PrfCandidates): RecoverPasskeyResult["candidates"] => ({
  first: prf.first && deriveMskFromPrfOutput(prf.first),
  second: prf.second && deriveMskFromPrfOutput(prf.second),
})

const PROBE_WAIT_MS = 1000

async function answeredInTime<T>(probe: Promise<T>, fallback: T): Promise<T> {
  try {
    return await within(probe, "passkey probe", { ms: PROBE_WAIT_MS })
  } catch (error) {
    if (error instanceof WalletError && error.code === "timeout") return fallback
    throw error
  }
}

export type RecoverPasskeyRequest = {
  credentialId?: string
  credentialIds?: readonly string[]
  discover?: boolean
  signal?: AbortSignal
  own?: PasskeyRequestScope
  phone?: boolean
  chosen?: boolean
  unlock?: boolean
}

export type { MismatchVerdict, Observation }
export type { AccountPasskeys, BeginRecoveryResult, UnsettledRecovery }
export type { RecoverResult as WebRecoverResult }
export { isUnsettled }

type UnlockFlight = { promise: Promise<void>; signal?: AbortSignal }

type UnlockOptions = {
  signal?: AbortSignal
  own?: PasskeyRequestScope
  phone?: boolean
  credentialId?: string
}

type RecoveryAsk = {
  credentialIds?: string[]
  transports?: readonly string[]
  securityKey?: boolean
  signal?: AbortSignal
  own?: PasskeyRequestScope
  phone?: boolean
  chosen?: { transports?: readonly string[] }
}

const mismatchData = (err: unknown) =>
  err instanceof WalletError && err.code === "passkey.storedAddressMismatch" ? err.data : undefined

export const mismatchVerdictOf = (err: unknown): MismatchVerdict | undefined => {
  const verdict = mismatchData(err)?.verdict
  return verdict === "wrong-key" || verdict === "not-reproduced" ? verdict : undefined
}

export const observedOf = (
  err: unknown,
): Pick<Observation, "attachment" | "recordAaguid"> | undefined => {
  const data = mismatchData(err)
  if (!data) return undefined
  const { attachment, recordAaguid } = data
  return {
    attachment:
      attachment === "platform" || attachment === "cross-platform" ? attachment : undefined,
    recordAaguid,
  }
}

const hintedKeyMismatch = () =>
  new WalletError(
    "passkey.hintedKeyMismatch",
    "The hinted passkey key does not match the passkey that signed",
  )

const noPasskeySession = () =>
  new WalletError(
    "account.noPasskeySession",
    "no passkey session on this device — enter with your passkey first",
  )

const sessionChanged = () =>
  new WalletError("account.sessionChanged", "the session changed while the passkey prompt was open")

const randomChallenge = () => Buffer.from(crypto.getRandomValues(new Uint8Array(32)))

export type StoredAccountSnapshot =
  | { kind: "webauthn"; credentialId: string; pubkey: string; address: string }
  | { kind: "other" }

const normalKey = (hex: string) => hex.replace(/^0x/i, "").toLowerCase()
const hexBytes = (hex: string) => new Uint8Array(Buffer.from(normalKey(hex), "hex"))
const sameHex = (a: string, b: string) => normalKey(a) === normalKey(b)
const setOf = (record: Pick<RecoveryMetadata, "pubkey" | "passkeySet">): string[] =>
  (record.passkeySet ?? [record.pubkey]).map(normalKey)
const memberOf = (passkeys: readonly string[], pubkey: string) =>
  passkeys.some((key) => sameHex(key, pubkey))
const strictlyContains = (set: readonly string[], subset: readonly string[]) =>
  set.length > subset.length && subset.every((key) => memberOf(set, key))
const envelopeOf = (backup: NonNullable<RecoveryMetadata["backup"]>) => ({
  envelope: hexBytes(backup.envelope),
  account: backup.account as Address,
})
const backupFactsOf = (
  assertion: PasskeyAssertResult | undefined,
  record: RecoveryMetadata | undefined,
  route: BackupSignInRoute,
): BackupSignInFacts => ({
  ...(assertion?.backupEligible !== undefined ? { backupEligible: assertion.backupEligible } : {}),
  ...(record?.prfAaguid ? { aaguid: record.prfAaguid } : {}),
  route,
})
export type AddressDeriver = (msk: Fr, passkeys: readonly string[]) => Promise<string>
type AuthAnalytics = BackupSignInAnalytics & { readonly passkeys: SigningPasskeys }

export type WebAlphaAuthServiceOptions = {
  analytics: AuthAnalytics
  database: Database
  device: Device
  sessionLock: SessionLock
  rpId: string
  now: () => number
  rpName?: string
  ceremony: PasskeyCeremony
  signing?: SigningReport
  posture?: () => DevicePosture
  misreportsCrossDevice?: () => boolean
  trustsAttachmentLabel?: () => boolean
  userAgent?: () => Promise<UserAgentInfo>
  laptopHints?: null
  extraProviders?: readonly string[]
  laptopCreation?: () => Promise<LaptopCreation>
  onSessionSaved?: () => Promise<void>
}

export class WebAlphaAuthService implements SignInAuth, SignupAuth {
  private readonly ceremony: PasskeyCeremony
  private readonly analytics: AuthAnalytics
  private readonly signing: SigningReport | undefined
  private readonly identityMap: WebPasskeyIdentityMap
  private readonly database: Database
  readonly device: Device
  private readonly environment: PasskeyEnvironmentStore
  private readonly withSessionLock: SessionLock
  readonly rpId: string
  private readonly rpName: string
  private retired: RetiredSession | undefined
  private readonly posture: () => DevicePosture
  private readonly misreportsCrossDevice: () => boolean
  private readonly trustsAttachmentLabel: () => boolean
  private readonly userAgent: () => Promise<UserAgentInfo>
  private readonly laptopHints: null | undefined
  private readonly extraProviders: readonly string[] | undefined
  private readonly onSessionSaved: () => Promise<void>
  private readonly probeEnabled: boolean
  private readonly laptopCreation: () => Promise<LaptopCreation>
  private heldCreation?: { creation: LaptopCreation; choice?: SignUpChoice }
  private appleRefused = false

  private msk?: Fr
  private authProvider?: AlphaAuthProvider
  private unlocking?: UnlockFlight
  private restoring?: Promise<void>
  private restoreSuppressed = false
  private epoch = 0
  private fence = 0
  private sessionWrites = 0
  private sessionWritesInFlight = 0
  private staleRecords = false
  private deriveAddress?: AddressDeriver
  private readAccount?: () => Promise<StoredAccountSnapshot | null>
  private writeSigner?: (signer: WebAuthnData) => Promise<void>
  private readonly derivedKeys = new Map<string, Uint8Array>()
  private signingWindow?: AbortController

  constructor(options: WebAlphaAuthServiceOptions) {
    this.ceremony = options.ceremony
    this.analytics = options.analytics
    this.signing = options.signing
    this.database = options.database
    this.device = options.device
    this.environment = {
      last: () => options.device.get().passkeyEnv,
      save: (record) => writeDeviceKeys(options.database, { passkeyEnv: JSON.stringify(record) }),
    }
    this.withSessionLock = options.sessionLock
    this.identityMap = new WebPasskeyIdentityMap(options.database, options.rpId, options.now)
    this.rpId = options.rpId
    this.rpName = options.rpName ?? PASSKEY_RP_NAME
    this.posture = options.posture ?? currentDevicePosture
    this.misreportsCrossDevice = options.misreportsCrossDevice ?? currentMisreportsCrossDevice
    this.trustsAttachmentLabel = options.trustsAttachmentLabel ?? currentTrustsAttachmentLabel
    this.userAgent = options.userAgent ?? userAgentInfoSoon
    this.laptopHints = options.laptopHints
    this.extraProviders = options.extraProviders
    this.probeEnabled = options.laptopHints !== null
    this.laptopCreation = options.laptopCreation ?? (() => currentLaptopCreation(this.posture()))
    this.onSessionSaved = options.onSessionSaved ?? (async () => {})
  }

  private laptopHintsForRoute(
    route?: SignInRoute,
    choice?: SignUpChoice,
  ): readonly PasskeyHint[] | null | undefined {
    if (this.laptopHints === null) return null
    if (route === "phone") return ["hybrid"]
    if (route === "security-key") return ["security-key"]
    if (route === "this-device" && (choice === "1password" || choice === "proton")) {
      return LAPTOP_LOCAL_HINTS
    }
    return undefined
  }

  private signInHints(): null | undefined {
    return this.laptopHints === null ? null : undefined
  }

  private readonly providerCredential = new WeakMap<AlphaAuthProvider, string>()

  private readonly implied = new Map<string, readonly string[] | "refused">()

  private readonly createdHandles = new Map<string, string>()

  private readonly createdSecurityKeys = new Set<string>()

  private readonly createdNonDiscoverable = new Set<string>()

  private readonly backupFlags = new Map<string, boolean>()

  private readonly answers = new Map<string, { where: PasskeyAnswer; owns?: () => boolean }>()

  private answerSeen(credentialId: string): PasskeyAnswer | undefined {
    const seen = this.answers.get(credentialId)
    if (seen?.owns && !seen.owns()) {
      this.answers.delete(credentialId)
      return undefined
    }
    return seen?.where
  }

  private answerOf(evidence: {
    authenticatorAttachment?: PasskeyAttachment
    backupEligible?: boolean
  }): PasskeyAnswer | undefined {
    if (this.answeredLocally(evidence.authenticatorAttachment)) {
      return this.labelTrusted() ? "local" : undefined
    }
    const elsewhere =
      this.posture() === "laptop" &&
      evidence.authenticatorAttachment === "cross-platform" &&
      evidence.backupEligible === true
    return elsewhere ? "remote" : undefined
  }

  private labelTrusted(): boolean {
    return this.trustsAttachmentLabel() && !this.misreportsCrossDevice()
  }

  private async learnAnswer(
    evidence: {
      credentialId: string
      authenticatorAttachment?: PasskeyAttachment
      backupEligible?: boolean
    },
    owns?: () => boolean,
  ): Promise<void> {
    const where = this.answerOf(evidence)
    if (!where || (owns && !owns())) return
    await bestEffort(
      "storage.unavailable",
      this.identityMap.setAnswered(evidence.credentialId, where, owns),
    )
    if (owns && !owns()) return
    this.answers.set(evidence.credentialId, { where, owns })
  }

  private async learnBackupFlag(
    evidence: { credentialId: string; backupEligible?: boolean },
    owns?: () => boolean,
  ): Promise<void> {
    const { credentialId, backupEligible } = evidence
    if (backupEligible === undefined || (owns && !owns())) return
    const kept = !this.backupFlags.has(credentialId)
    if (kept) this.backupFlags.set(credentialId, backupEligible)
    await bestEffort(
      "storage.unavailable",
      this.identityMap.setBackupEligible(credentialId, backupEligible, owns),
    )
    if (kept && owns && !owns()) this.backupFlags.delete(credentialId)
  }

  private async learn(
    evidence: {
      credentialId: string
      authenticatorAttachment?: PasskeyAttachment
      backupEligible?: boolean
    },
    owns?: () => boolean,
  ): Promise<void> {
    const flag = this.learnBackupFlag(evidence, owns)
    await this.learnAnswer(evidence, owns)
    await flag
    const transports = impliedKeyTransports(evidence)
    if (!transports) return
    if (owns && !owns()) return
    this.implied.set(evidence.credentialId, transports)
    await bestEffort(
      "storage.unavailable",
      this.identityMap.setInferredTransports(evidence.credentialId, transports, owns),
    )
  }

  private async keyTransports(
    credentialId: string,
  ): Promise<{ transports: readonly string[]; inferred: boolean } | undefined> {
    return this.keyTransportsOf(credentialId, await this.identityMap.get(credentialId))
  }

  private keyTransportsOf(
    credentialId: string,
    record: RecoveryMetadata | undefined,
  ): { transports: readonly string[]; inferred: boolean } | undefined {
    if (record?.transports) {
      return isPhysicalOnly(record.transports)
        ? { transports: record.transports, inferred: false }
        : undefined
    }
    const implied = this.implied.get(credentialId)
    if (implied === "refused") return undefined
    const transports = record?.inferredTransports ?? implied
    return transports ? { transports, inferred: true } : undefined
  }

  private async reachOf(
    credentialId: string,
    chosen = false,
  ): Promise<Pick<RecoveryAsk, "transports" | "securityKey" | "chosen">> {
    const record = await this.identityMap.get(credentialId)
    const key = this.keyTransportsOf(credentialId, record)
    const steer = record?.transports ?? key?.transports
    return {
      transports: record?.transports,
      securityKey: key !== undefined,
      ...(chosen ? { chosen: steer ? { transports: steer } : {} } : {}),
    }
  }

  private steeringFor(credentialId: string): SigningSteering {
    return {
      transports: () => this.keyTransports(credentialId),
      learned: (assertion) => void this.learn(assertion),
      refused: () => {
        this.implied.set(credentialId, "refused")
        void bestEffort(
          "storage.unavailable",
          this.identityMap.setInferredTransports(credentialId, undefined),
        )
      },
    }
  }

  setAddressDeriver(derive: AddressDeriver): void {
    this.deriveAddress = derive
  }

  setAccountReader(read: () => Promise<StoredAccountSnapshot | null>): void {
    this.readAccount = read
  }

  setSignerWriter(write: (signer: WebAuthnData) => Promise<void>): void {
    this.writeSigner = write
  }

  providerFor(passkey: {
    credentialId: string
    pubkeyHex: string
    passkeys: readonly string[]
    signal?: () => AbortSignal | undefined
  }): AlphaAuthProvider {
    return this.buildProvider(
      hexBytes(passkey.pubkeyHex),
      passkey.credentialId,
      passkey.passkeys,
      passkey.signal,
    )
  }

  private asking(own?: PasskeyRequestScope): PasskeyCeremony {
    return own ? own(this.ceremony) : this.ceremony
  }

  private async assertForRecovery(
    posture: DevicePosture,
    challenge: Buffer,
    ask: RecoveryAsk = {},
  ): Promise<PasskeyAssertResult> {
    const {
      credentialIds,
      transports,
      securityKey = false,
      signal,
      own,
      phone = false,
      chosen,
    } = ask
    const localAllowed = posture === "laptop" && !(phone && this.labelTrusted())
    return runPasskeyAssertion(this.asking(own), {
      posture,
      rpId: this.rpId,
      challenge: new Uint8Array(challenge),
      credentialIds,
      transports,
      laptopHints: this.signInHints(),
      misreportsCrossDevice: this.misreportsCrossDevice(),
      localAllowed,
      steerToPhone: phone,
      securityKey,
      ...(chosen ? { chosen } : {}),
      ...(signal ? { signal } : {}),
      observe: async ({ result }) => {
        void this.learn(result, () => !signal?.aborted)
        const known = await this.identityMap.get(result.credentialId)
        void recordPasskeyEnvironment({ aaguid: known?.prfAaguid, posture }, this.environment)
      },
    })
  }

  private observationOf(
    assertion: PasskeyAssertResult,
    steered = false,
    record?: RecoveryMetadata,
  ): Observation {
    const attachment =
      steered && !this.labelTrusted() ? undefined : assertion.authenticatorAttachment
    return {
      credentialId: assertion.credentialId,
      attachment,
      ...(record?.prfAaguid ? { recordAaguid: record.prfAaguid } : {}),
    }
  }

  private async openingRecord(credentialId: string): Promise<RecoveryMetadata | undefined> {
    const record = await this.identityMap.get(credentialId)
    if (record && (!opensWallet(record) || !memberOf(setOf(record), record.pubkey))) {
      throw new WalletError("passkey.credentialRotated")
    }
    return record
  }

  async probePhoneReach(): Promise<PhoneReach> {
    if (!this.probeEnabled) return "unknown"
    return answeredInTime(currentPhoneReach(this.posture()), "unknown")
  }

  probeLaptopCreation(): Promise<LaptopCreation> {
    const creation = this.laptopCreation().then((c) =>
      this.appleRefused ? withoutManager(c, "apple") : c,
    )
    return answeredInTime(creation, { local: false, chromeTip: false })
  }

  useLaptopCreation(creation: LaptopCreation, choice?: SignUpChoice): void {
    this.heldCreation = { creation, choice }
  }

  private recovered({
    assertion,
    candidates,
    pubkey,
    passkeys,
    record,
    steered = false,
    opened,
    staleSet,
  }: {
    assertion: PasskeyAssertResult
    candidates: RecoverPasskeyResult["candidates"]
    pubkey: Uint8Array
    passkeys: readonly string[]
    record?: RecoveryMetadata
    steered?: boolean
    opened?: { backup: NonNullable<RecoveryMetadata["backup"]>; backupFacts: BackupSignInFacts }
    staleSet?: readonly string[]
  }): RecoverResult {
    const userHandle = decodeUserHandle(assertion.userHandle)
    const backup = opened?.backup ?? record?.backup
    return {
      authProvider: this.buildProvider(pubkey, assertion.credentialId, passkeys),
      credentialId: assertion.credentialId,
      pubkey: Buffer.from(pubkey).toString("hex"),
      passkeys,
      candidates,
      preferredSlot: preferredSlot(assertion.authenticatorAttachment, record?.prfSlot),
      hasPersistedSlot: record?.prfSlot !== undefined,
      candidateSource: "webauthn",
      expectedAddress: record?.l2Address,
      authenticatorType: record?.authenticatorType ?? "platform",
      ...(userHandle ? { userHandle } : {}),
      ...(backup ? { backup } : {}),
      ...(opened ? { backupFacts: opened.backupFacts } : {}),
      ...(staleSet ? { staleSet } : {}),
      observed: this.observationOf(assertion, steered, record),
    }
  }

  private async openedCandidate(
    assertion: PasskeyAssertResult,
    envelope: Uint8Array,
    account: Address,
    record: RecoveryMetadata | undefined,
    steered: boolean,
    route: BackupSignInRoute,
  ): Promise<{ candidates: RecoverPasskeyResult["candidates"]; backupFacts: BackupSignInFacts }> {
    const backupFacts = backupFactsOf(assertion, record, route)
    try {
      const slot = envelopeSlot(envelope)
      const msk = await openBackupEnvelope(assertion, {
        envelope,
        account,
        credentialId: assertion.credentialId,
      })
      return { candidates: { [slot]: msk }, backupFacts }
    } catch (err) {
      if (err instanceof WalletError && err.code === "passkey.envelopeUnopened")
        noteBackupSignIn(this.analytics, "failed", backupFacts)
      throw this.withObservation(err, assertion, steered, record)
    }
  }

  private buildProvider(
    pubkey: Uint8Array,
    credentialId: string,
    passkeys: readonly string[],
    signalOf: () => AbortSignal | undefined = () => this.signingWindow?.signal,
  ): WebAuthnAlphaAuthProvider {
    const buf = Buffer.from(pubkey)
    if (!memberOf(passkeys, buf.toString("hex"))) {
      throw new WalletError("invariant", "the signing key is not in its account's passkey set")
    }
    const signFn = makeWebauthnSignFn(
      this.analytics.passkeys,
      this.ceremony,
      this.rpId,
      credentialId,
      pubkey,
      this.steeringFor(credentialId),
      this.signing,
    )
    const sign: typeof signFn = async (challenge, opts) => {
      const signal = opts?.signal ?? signalOf()
      signal?.throwIfAborted()
      return signFn(challenge, signal ? { ...opts, signal } : opts)
    }
    const provider = new WebAuthnAlphaAuthProvider(
      buf.subarray(0, 32),
      buf.subarray(32, 64),
      sign,
      passkeys,
    )
    this.providerCredential.set(provider, credentialId)
    return provider
  }

  beginSigning(): AbortController {
    this.signingWindow = new AbortController()
    return this.signingWindow
  }

  endSigning(controller: AbortController): void {
    if (this.signingWindow === controller) this.signingWindow = undefined
  }

  async getAuthProvider(): Promise<AlphaAuthProvider | undefined> {
    if (!this.msk) await this.restoreFromCache()
    await this.sessionSettled()
    if (this.authProvider) return this.authProvider
    const epoch = this.epoch
    const credentialId = this.device.get().credentialId
    const record = credentialId
      ? await this.identityMap.get(credentialId)
      : await this.identityMap.getOpeningRecord()
    if (this.sessionMoved(epoch, credentialId)) {
      await this.sessionSettled()
      return this.getAuthProvider()
    }
    if (this.authProvider) return this.authProvider
    if (!record) return undefined
    this.authProvider = this.buildProvider(
      hexBytes(record.pubkey),
      record.credentialId,
      setOf(record),
    )
    return this.authProvider
  }

  async getSecretKey(): Promise<Fr | undefined> {
    if (!this.msk) await this.restoreFromCache()
    return this.msk
  }

  async sessionKeys(): Promise<{ secretKey: Fr; authProvider: AlphaAuthProvider } | undefined> {
    if (!this.msk) await this.restoreFromCache()
    await this.sessionSettled()
    const { msk: secretKey, authProvider } = this
    return secretKey && authProvider ? { secretKey, authProvider } : undefined
  }

  async signMetadataChallenge(challenge: `0x${string}`, opts?: { signal?: AbortSignal }) {
    const storageId = this.device.get().storageId
    const credentialId = this.device.get().credentialId
    const moved = () =>
      this.device.get().storageId !== storageId || this.device.get().credentialId !== credentialId
    const provider = await this.getAuthProvider()
    if (!storageId || !credentialId || !(provider instanceof WebAuthnAlphaAuthProvider))
      throw noPasskeySession()
    if (moved()) throw sessionChanged()
    const result = await provider.signChallenge(Buffer.from(challenge.slice(2), "hex"), opts)
    if (moved()) throw sessionChanged()
    const clientDataJSON =
      typeof result.clientDataJSON === "string"
        ? result.clientDataJSON
        : new TextDecoder().decode(result.clientDataJSON)
    return {
      signature: `0x${Buffer.from(result.signature).toString("hex")}`,
      webauthn: {
        authenticatorData: `0x${Buffer.from(result.authenticatorData).toString("hex")}`,
        clientDataJSON,
        challengeIndex: clientDataJSON.indexOf('"challenge"'),
        typeIndex: clientDataJSON.indexOf('"type"'),
      },
    }
  }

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
    if (this.sessionWritesInFlight > 0) return
    const device = this.device.get()
    const { storageId, credentialId } = device
    const cache = cachedMsk(device)
    if (!cache) return
    const epoch = this.epoch
    const writes = this.sessionWrites
    const proof = await this.proveCache(cache, storageId, credentialId)
    if (this.epoch !== epoch) return
    if (this.sessionWritesInFlight > 0 || this.sessionWrites !== writes) return
    if (proof.kind === "unknown") return
    if (proof.kind === "invalid") {
      await this.dropInvalidCache(cache, storageId, credentialId)
      return
    }
    this.msk = proof.msk
    this.derivedKeys.clear()
    const kept =
      this.authProvider && this.providerCredential.get(this.authProvider) === cache.credentialId
    if (kept) return
    this.authProvider = this.buildProvider(
      hexBytes(proof.record.pubkey),
      cache.credentialId,
      setOf(proof.record),
    )
  }

  private async dropInvalidCache(
    cache: CachedMsk,
    storageId: string | null,
    credentialId: string | null,
  ): Promise<void> {
    if (storageId && cache.storageId === storageId && cache.credentialId === credentialId) {
      await writeSessionTuple(this.database, NO_SESSION)
      return this.onSessionSaved()
    }
    return clearCachedMsk(this.database)
  }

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
    if (!record?.l2Address || !opensWallet(record) || !memberOf(setOf(record), record.pubkey)) {
      return { kind: "invalid" }
    }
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
      derived = await deriveAddress(msk, setOf(record))
    } catch {
      return { kind: "unknown" }
    }
    if (
      snapshot?.kind !== "webauthn" ||
      !sameHex(derived, record.l2Address) ||
      !sameHex(derived, snapshot.address) ||
      !(await this.signsForWallet(snapshot, cache.credentialId, record))
    ) {
      return { kind: "invalid" }
    }
    return { kind: "valid", msk, record }
  }

  private async signsForWallet(
    signer: { credentialId: string; pubkey: string },
    credentialId: string,
    record: RecoveryMetadata,
  ): Promise<boolean> {
    if (signer.credentialId === credentialId) return sameHex(signer.pubkey, record.pubkey)
    const other = await this.identityMap.get(signer.credentialId)
    return (
      !!other &&
      opensWallet(other) &&
      sameHex(other.pubkey, signer.pubkey) &&
      sameHex(other.l2Address, record.l2Address) &&
      memberOf(setOf(record), other.pubkey)
    )
  }

  async getDerivedKey(domain: string): Promise<Uint8Array> {
    if (DOMAIN_SEPARATORS[domain] === undefined) {
      throw new WalletError("invariant", `Unknown derived-key domain: ${domain}`)
    }
    const hit = this.derivedKeys.get(domain)
    if (hit) return hit
    if (!this.msk) {
      throw new WalletError(
        "invariant",
        "MSK is not available; unlock (recover + commit) before deriving keys",
      )
    }
    const key = await deriveKeyFromSecret(this.msk, domain)
    this.derivedKeys.set(domain, key)
    return key
  }

  async createPasskey(
    accountName: string,
    updateStatus?: (status: string) => void,
    opts?: {
      mode?: "combined" | "platform" | "security-key"
      route?: SignInRoute
      signal?: AbortSignal
    },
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
    const { creation, choice } = this.heldCreation ?? {}
    this.heldCreation = undefined
    if (opts?.route === "this-device" && !creation?.local) {
      throw new WalletError("invariant", "laptop creation was not offered")
    }
    const localCreation =
      opts?.route === "this-device" && creation?.local
        ? {
            managers: creation.managers,
            appleWithdrawn: creation.withdrawn.includes("apple"),
            appleKeyAtCreation: appleKeyAtCreation(creation),
          }
        : undefined
    const asking = this.asking(scopeOfStatus(updateStatus))
    updateStatus?.("Creating passkey…")
    const userAgent = await this.userAgent()
    opts?.signal?.throwIfAborted()
    const creating = runPasskeyCreation(asking, {
      posture,
      rpId: this.rpId,
      rpName: this.rpName,
      userName: accountName,
      userAgent,
      laptopHints: this.laptopHintsForRoute(opts?.route, choice),
      ...(localCreation ? { localCreation } : {}),
      ...(choice === "proton" ? { extensionAllowed: true as const } : {}),
      extraProviders: this.extraProviders,
      misreportsCrossDevice: this.misreportsCrossDevice(),
      attachmentLabelTrusted: this.trustsAttachmentLabel(),
      ...(opts?.signal ? { signal: opts.signal } : {}),
      challengeForChained: async () => {
        updateStatus?.("Reading key material…")
        return new Uint8Array(randomChallenge())
      },
      observe: ({ phase, result }) => {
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
            this.environment,
          )
        }
      },
    })
    const { created, slot, prfOutput, securityKey, backupEligible, nonDiscoverable } =
      await (localCreation ? countingLocalRefusals(this.database, creating) : creating).catch(
        (err: unknown) => {
          if (err instanceof WalletError && appleRefusedHere(err)) this.appleRefused = true
          throw err
        },
      )
    const secretKey = deriveMskFromPrfOutput(prfOutput)
    const pubkey = Buffer.from(created.pubkey).toString("hex")
    const authProvider = this.buildProvider(created.pubkey, created.credentialId, [pubkey])
    this.createdHandles.set(created.credentialId, bytesToBase64Url(created.userHandle))
    if (securityKey) this.createdSecurityKeys.add(created.credentialId)
    if (nonDiscoverable) this.createdNonDiscoverable.add(created.credentialId)
    this.backupFlags.set(created.credentialId, backupEligible)

    return {
      authProvider,
      credentialId: created.credentialId,
      pubkey,
      secretKey,
      prfSlot: slot,
      prfAaguid: created.aaguid,
      authenticatorType: "platform",
      transports: created.transports,
    }
  }

  async createBackupPasskey(
    driver: BackupCreationDriver,
    ceremony: PasskeyCeremony,
    opts: {
      userName: string
      choice?: BackupAddChoice
      signUpAaguid?: string
      observe?: CeremonyObserver
      signal?: AbortSignal
    },
  ): Promise<BackupCreation> {
    const userAgent = await this.userAgent()
    opts.signal?.throwIfAborted()
    const creation = await driver(ceremony, {
      posture: this.posture(),
      rpId: this.rpId,
      rpName: this.rpName,
      userName: opts.userName,
      userAgent,
      extraProviders: this.extraProviders,
      challengeForChained: () => new Uint8Array(randomChallenge()),
      ...(opts.choice ? { choice: opts.choice } : {}),
      ...(opts.signUpAaguid ? { signUpAaguid: opts.signUpAaguid } : {}),
      ...(opts.observe ? { observe: opts.observe } : {}),
      ...(opts.signal ? { signal: opts.signal } : {}),
    })
    this.createdHandles.set(
      creation.created.credentialId,
      bytesToBase64Url(creation.created.userHandle),
    )
    return creation
  }

  async pickExistingBackup(
    driver: ExistingBackupDriver,
    ceremony: PasskeyCeremony,
    opts: {
      signUpCredentialId: string
      tag: string
      observe?: CeremonyObserver
      signal?: AbortSignal
    },
  ): Promise<ExistingBackupPasskey> {
    opts.signal?.throwIfAborted()
    return driver(ceremony, {
      rpId: this.rpId,
      signUpCredentialId: opts.signUpCredentialId,
      tag: opts.tag,
      challenge: () => new Uint8Array(randomChallenge()),
      ...(opts.observe ? { observe: opts.observe } : {}),
      ...(opts.signal ? { signal: opts.signal } : {}),
    })
  }

  async rootCredentialId(l2Address?: string): Promise<string | undefined> {
    return (await this.identityMap.getOpeningRecord(l2Address))?.credentialId
  }

  async accountRecord(l2Address: string): Promise<RecoveryMetadata | undefined> {
    return (
      (await this.identityMap.getRootRecord(l2Address)) ??
      (await this.identityMap.getOpeningRecord(l2Address))
    )
  }

  async recordFeePayer(credentialId: string, fpc: string, payer: FeePayerEntry): Promise<void> {
    await this.identityMap.setFeePayer(credentialId, fpc, payer)
  }

  async recordRecoveryMetadata(
    meta: StoredRecoveryMetadata,
    stillOwns?: () => boolean,
  ): Promise<void> {
    await this.identityMap.upsert(this.withCreation(meta), stillOwns)
    await this.recordLearned(meta.credentialId, stillOwns)
  }

  async stageRecoveryMetadata(w: Write, metas: readonly StoredRecoveryMetadata[]): Promise<void> {
    await this.identityMap.upsertIn(
      w,
      metas.map((meta) => this.withCreation(meta)),
    )
  }

  createdFacts(credentialId: string): { securityKey: boolean; backupEligible?: boolean } {
    const backupEligible = this.backupFlags.get(credentialId)
    return {
      securityKey: this.createdSecurityKeys.has(credentialId),
      ...(backupEligible !== undefined ? { backupEligible } : {}),
    }
  }

  private withCreation(meta: StoredRecoveryMetadata): StoredRecoveryMetadata {
    const userHandle = meta.userHandle ?? this.createdHandles.get(meta.credentialId)
    const securityKey = meta.securityKey || this.createdSecurityKeys.has(meta.credentialId)
    const backupEligible = this.backupFlags.get(meta.credentialId) ?? meta.backupEligible
    const nonDiscoverable =
      meta.nonDiscoverable || this.createdNonDiscoverable.has(meta.credentialId)
    return {
      ...meta,
      ...(userHandle ? { userHandle } : {}),
      ...(securityKey ? { securityKey: true } : {}),
      ...(backupEligible !== undefined ? { backupEligible } : {}),
      ...(nonDiscoverable ? { nonDiscoverable: true } : {}),
    }
  }

  async recordLearned(credentialId: string, stillOwns?: () => boolean): Promise<void> {
    const where = this.answerSeen(credentialId)
    if (where) {
      await bestEffort(
        "storage.unavailable",
        this.identityMap.setAnswered(credentialId, where, stillOwns),
      )
    }
    const implied = this.implied.get(credentialId)
    if (!implied || implied === "refused") return
    await bestEffort(
      "storage.unavailable",
      this.identityMap.setInferredTransports(credentialId, implied, stillOwns),
    )
  }

  commitSecret(input: CommitSecretInput): Promise<void>
  commitSecret(input: CommitSecretInput, stillOwns: () => boolean): Promise<number | false>
  async commitSecret(
    input: CommitSecretInput,
    stillOwns?: () => boolean,
  ): Promise<number | false | void> {
    return this.commit(input, stillOwns)
  }

  keyCached(): boolean {
    const device = this.device.get()
    return device.storageId !== null && cachedMsk(device)?.storageId === device.storageId
  }

  recordsStale(): boolean {
    return this.staleRecords
  }

  markRecordsStale(): void {
    this.staleRecords = true
  }

  sessionHeld(generation: number): boolean {
    return this.epoch === generation && this.sessionWritesInFlight === 0
  }

  holdsSession(credentialId: string): () => boolean {
    const epoch = this.epoch
    return () => this.msk !== undefined && !this.sessionMoved(epoch, credentialId)
  }

  async sessionAddress(): Promise<string | undefined> {
    const credentialId = this.device.get().credentialId
    return credentialId ? (await this.identityMap.get(credentialId))?.l2Address : undefined
  }

  private sessionMoved(epoch: number, credentialId: string | null): boolean {
    return (
      this.epoch !== epoch ||
      this.device.get().credentialId !== credentialId ||
      this.sessionWritesInFlight > 0
    )
  }

  private sessionSettled(): Promise<void> {
    return this.sessionWritesInFlight > 0 ? this.withSessionLock(async () => {}) : Promise.resolve()
  }

  private async commit(
    input: CommitSecretInput,
    stillOwns?: () => boolean,
  ): Promise<number | false> {
    const fence = this.fence
    const storageId = await storageIdFromSecret(new Uint8Array(input.secretKey.toBuffer()))
    const credentialId = this.providerCredential.get(input.authProvider)
    let followed: Promise<void> | undefined
    const committed = await this.withSessionLock(async () => {
      if (this.fence !== fence) return false
      if (stillOwns && !stillOwns()) return false
      const replaced = tupleOf(this.device.get())
      const held = replaced.storageId
      const leavesStale =
        held !== storageId && (held !== null || (await holdsAccountRecords(storageId)))
      this.sessionWrites++
      this.sessionWritesInFlight++
      try {
        await writeSessionTuple(this.database, {
          storageId,
          credentialId: credentialId ?? null,
          msk: credentialId
            ? JSON.stringify({
                v: 1,
                storageId,
                credentialId,
                msk: input.secretKey.toString(),
              } satisfies CachedMsk)
            : null,
        })
        if (this.fence !== fence) return false
        if (stillOwns && !stillOwns()) {
          try {
            await writeSessionTuple(this.database, replaced)
          } catch (err) {
            this.clear()
            this.restoreSuppressed = true
            throw err
          }
          return false
        }

        if (leavesStale) this.staleRecords = true
        followed = this.onSessionSaved()
        this.epoch++
        this.restoreSuppressed = false
        this.msk = input.secretKey
        this.authProvider = input.authProvider
        this.derivedKeys.clear()
        return this.epoch
      } finally {
        this.sessionWritesInFlight--
      }
    })
    if (committed !== false && credentialId) {
      void bestEffort("storage.unavailable", this.identityMap.setUsed(credentialId))
    }
    await followed
    return committed
  }

  isUnlocked(): boolean {
    return this.msk !== undefined
  }

  async unlock(deriveAddress: AddressDeriver, options: UnlockOptions = {}): Promise<void> {
    await this.restoreFromCache()
    if (this.msk) return
    const current = this.unlocking
    if (current && !current.signal?.aborted) return current.promise
    const flight: UnlockFlight = {
      signal: options.signal,
      promise: this.runUnlock(deriveAddress, options).finally(() => {
        if (this.unlocking === flight) this.unlocking = undefined
      }),
    }
    this.unlocking = flight
    return flight.promise
  }

  private async runUnlock(deriveAddress: AddressDeriver, options: UnlockOptions): Promise<void> {
    const { signal, own, phone, credentialId: asked } = options
    const storageId = this.device.get().storageId
    const sessionId = this.device.get().credentialId
    const epoch = this.epoch
    const session = sessionId ? await this.identityMap.get(sessionId) : undefined
    if (!storageId || !sessionId || !session?.l2Address) throw noPasskeySession()
    const credentialId = asked ?? sessionId
    const record =
      credentialId === sessionId ? session : await this.sameWalletRecord(session, credentialId)
    const stillOwns = () => this.epoch === epoch && !signal?.aborted
    signal?.throwIfAborted()
    const backupFacts = record.backup ? backupFactsOf(undefined, record, "unlock") : undefined
    let recovered: RecoverResult | undefined
    try {
      recovered = await this.recoverPasskey({
        credentialId,
        signal,
        ...(own ? { own } : {}),
        ...(phone ? { phone } : {}),
        ...(asked ? { chosen: true } : {}),
        unlock: true,
      })
      if (
        recovered.credentialId !== credentialId ||
        recovered.expectedAddress !== record.l2Address
      ) {
        throw new WalletError("passkey.unasked")
      }
      let msk: Fr
      try {
        msk = await selectRecoveredMsk(recovered, (candidate) =>
          deriveAddress(candidate, recovered!.passkeys ?? [recovered!.pubkey]),
        )
      } catch (err) {
        throw this.tagRecordMismatch(err, recovered)
      }
      signal?.throwIfAborted()
      const committed = await this.commit(
        { secretKey: msk, authProvider: recovered.authProvider },
        stillOwns,
      )
      if (!committed) {
        signal?.throwIfAborted()
        throw sessionChanged()
      }
      if (credentialId !== sessionId) {
        await bestEffort(
          "storage.unavailable",
          this.withSessionLock(async () => {
            if (!this.sessionHeld(committed)) return
            await this.writeSigner?.({
              credentialId,
              pubkey: record.pubkey,
              authenticatorType: record.authenticatorType ?? "platform",
            })
          }),
        )
      }
    } catch (err) {
      if (backupFacts && !(err instanceof WalletError && err.code === "passkey.envelopeUnopened")) {
        const facts = recovered?.backupFacts ?? backupFacts
        if (isPasskeyCancelled(err)) noteBackupSignIn(this.analytics, "cancelled", facts)
        else if (err instanceof WalletError && isPasskeyRefusal(err.code))
          noteBackupSignIn(this.analytics, "refused", facts)
        else noteBackupSignIn(this.analytics, "failed", facts)
      }
      throw err
    }
    if (backupFacts)
      noteBackupSignIn(this.analytics, "succeeded", recovered.backupFacts ?? backupFacts)
  }

  private async sameWalletRecord(
    session: RecoveryMetadata,
    credentialId: string,
  ): Promise<RecoveryMetadata> {
    const record = await this.identityMap.get(credentialId)
    if (
      !record ||
      !sameHex(record.l2Address, session.l2Address) ||
      !opensWallet(record) ||
      !memberOf(setOf(record), record.pubkey) ||
      !memberOf(setOf(session), record.pubkey)
    ) {
      throw new WalletError("passkey.unasked")
    }
    return record
  }

  mismatchVerdict(recovered: RecoverResult): MismatchVerdict {
    const boundSlotEvaluated =
      recovered.hasPersistedSlot && recovered.candidates[recovered.preferredSlot] !== undefined
    return this.answeredLocally(recovered.observed?.attachment) && boundSlotEvaluated
      ? "wrong-key"
      : "not-reproduced"
  }

  answeredLocally(attachment: PasskeyAttachment | undefined): boolean {
    return this.posture() === "laptop" && attachment === "platform"
  }

  private tagRecordMismatch(err: unknown, recovered: RecoverResult): unknown {
    if (!(err instanceof WalletError && err.code === "passkey.storedAddressMismatch")) return err
    return judgedMismatch(err, this.mismatchVerdict(recovered), recovered.observed)
  }

  private withObservation(
    err: unknown,
    assertion: PasskeyAssertResult,
    steered = false,
    record?: RecoveryMetadata,
  ): unknown {
    if (!(err instanceof WalletError)) return err
    const { attachment, recordAaguid } = this.observationOf(assertion, steered, record)
    return new WalletError(err.code, err.detail, {
      cause: err,
      data: {
        ...err.data,
        ...(attachment && { attachment }),
        ...(recordAaguid && { recordAaguid }),
      },
    })
  }

  async beginRecovery(request?: string | RecoverPasskeyRequest): Promise<BeginRecoveryResult> {
    const posture = this.posture()
    const asked = typeof request === "string" ? { credentialId: request } : request
    const listed = asked?.credentialIds
    const rootId =
      asked?.discover || listed
        ? undefined
        : asked?.credentialId ?? (await this.identityMap.getOpeningRecord())?.credentialId
    const named = listed ?? (rootId ? [rootId] : [])
    const assertion = await this.assertForRecovery(posture, randomChallenge(), {
      ...(named.length > 0 ? { credentialIds: [...named] } : {}),
      ...(rootId ? await this.reachOf(rootId, asked?.chosen) : {}),
      signal: asked?.signal,
      own: asked?.own,
      phone: asked?.phone,
    })
    if (named.length > 0 && !named.includes(assertion.credentialId)) {
      throw new WalletError("passkey.unasked")
    }
    const record = await this.openingRecord(assertion.credentialId)
    const steered = asked?.phone === true
    if (record?.backup) {
      const pubkeyCandidates = await candidatePubkeys(assertion)
      if (!pubkeyCandidates.includes(normalKey(record.pubkey)))
        throw new WalletError("passkey.credentialRotated")
      const { account, envelope } = envelopeOf(record.backup)
      const route = asked?.unlock ? "unlock" : "enter"
      const opened = await this.openedCandidate(
        assertion,
        envelope,
        account,
        record,
        steered,
        route,
      )
      return this.recovered({
        assertion,
        candidates: opened.candidates,
        pubkey: hexBytes(record.pubkey),
        passkeys: setOf(record),
        record,
        steered,
        opened: { backup: record.backup, backupFacts: opened.backupFacts },
      })
    }
    const { osFamily } = await this.userAgent()
    let candidates: RecoverPasskeyResult["candidates"]
    try {
      candidates = toFrCandidates(candidatesFrom(assertion, osFamily))
    } catch (err) {
      throw this.withObservation(err, assertion, steered, record)
    }

    const pubkeyCandidates = await candidatePubkeys(assertion)
    const userHandle = decodeUserHandle(assertion.userHandle)
    if (record) {
      if (!pubkeyCandidates.includes(normalKey(record.pubkey)))
        throw new WalletError("passkey.credentialRotated")
      return this.recovered({
        assertion,
        candidates,
        pubkey: hexBytes(record.pubkey),
        passkeys: setOf(record),
        record,
        steered,
      })
    }

    return {
      candidates,
      preferredSlot: preferredSlot(assertion.authenticatorAttachment, undefined),
      expectedAddress: undefined,
      candidateSource: "webauthn",
      authenticatorType: "platform",
      credentialId: assertion.credentialId,
      pubkeyCandidates,
      observed: this.observationOf(assertion, steered),
      ...(userHandle ? { userHandle } : {}),
      adopt: (account) => this.settleOnAccount(assertion, account, steered),
      settle: async (pubkey?: string, attempt?: AbortSignal, passkeys?: readonly string[]) => {
        if (pubkey !== undefined) {
          const wanted = normalKey(pubkey)
          if (!pubkeyCandidates.includes(wanted)) {
            throw new WalletError(
              "invariant",
              "That key is not a candidate of this sign-in's signature",
            )
          }
          const set = passkeys ? passkeys.map(normalKey) : [wanted]
          return this.recovered({
            assertion,
            candidates,
            pubkey: hexBytes(wanted),
            passkeys: set,
            steered,
          })
        }
        const second = await this.asking(asked?.own).assert({
          rpId: this.rpId,
          challenge: new Uint8Array(randomChallenge()),
          credentialIds: [assertion.credentialId],
          ...(attempt ? { signal: attempt } : {}),
        })
        void this.learnAnswer(second, () => !attempt?.aborted)
        const recoveredKey = await recoverPubkeyFromAssertions(assertion, second)
        const own = Buffer.from(recoveredKey).toString("hex")
        return this.recovered({
          assertion,
          candidates,
          pubkey: recoveredKey,
          passkeys: [own],
          steered,
        })
      },
    }
  }

  async recoverPasskey(request?: string | RecoverPasskeyRequest): Promise<RecoverResult> {
    const begun = await this.beginRecovery(request)
    return isUnsettled(begun) ? begun.settle() : begun
  }

  async adoptAccountPasskey(
    hint: AccountPasskeys & { signal?: AbortSignal; own?: PasskeyRequestScope; phone?: boolean },
  ): Promise<RecoverResult> {
    const posture = this.posture()
    const { keys, chosen } = hint
    const rawIds = candidateCredentialIds(keys)
    if (chosen !== undefined && !rawIds.includes(chosen)) throw hintedKeyMismatch()
    const named = chosen !== undefined ? [chosen] : rawIds
    const pinned = named.length === 1 ? named[0] : undefined
    const assertion = await this.assertForRecovery(posture, randomChallenge(), {
      ...(named.length > 0 ? { credentialIds: named } : {}),
      ...(pinned ? await this.reachOf(pinned, chosen !== undefined) : {}),
      signal: hint.signal,
      own: hint.own,
      phone: hint.phone,
    })
    if (chosen !== undefined && assertion.credentialId !== chosen) {
      throw new WalletError("passkey.unasked")
    }
    return this.settleOnAccount(assertion, hint, hint.phone === true)
  }

  private async settleOnAccount(
    assertion: PasskeyAssertResult,
    { account, keys }: AccountPasskeys,
    steered: boolean,
  ): Promise<RecoverResult> {
    const record = await this.openingRecord(assertion.credentialId)
    const answer = answeringKey(keys, assertion.credentialId)
    if (!answer) throw hintedKeyMismatch()
    const wanted = normalKey(answer.key.pubkeyHex)
    if (!(await candidatePubkeys(assertion)).includes(wanted)) throw hintedKeyMismatch()
    if (record && !sameHex(record.pubkey, wanted)) throw hintedKeyMismatch()
    const pubkey = hexBytes(wanted)
    const listed = [...new Set(keys.map((k) => normalKey(k.pubkeyHex)))]
    const recorded = record ? setOf(record) : undefined
    const passkeys = recorded && strictlyContains(recorded, listed) ? recorded : listed
    const staleSet = recorded && strictlyContains(listed, recorded) ? recorded : undefined
    if (answer.by === "raw" || answer.key.parsed.kind !== "envelope-prefixed") {
      const { osFamily } = await this.userAgent()
      let candidates: RecoverPasskeyResult["candidates"]
      try {
        candidates = toFrCandidates(candidatesFrom(assertion, osFamily))
      } catch (err) {
        throw this.withObservation(err, assertion, steered, record)
      }
      return this.recovered({ assertion, candidates, pubkey, passkeys, record, steered, staleSet })
    }
    const envelope = answer.key.parsed.envelope
    const opened = await this.openedCandidate(
      assertion,
      envelope,
      account,
      record,
      steered,
      "enter",
    )
    return this.recovered({
      assertion,
      candidates: opened.candidates,
      pubkey,
      passkeys,
      record,
      steered,
      opened: {
        backup: { account, envelope: `0x${Buffer.from(envelope).toString("hex")}` },
        backupFacts: opened.backupFacts,
      },
      staleSet,
    })
  }

  async recoverFromCache(options?: { restore?: boolean }): Promise<RecoverResult | undefined> {
    if (!this.msk && options?.restore !== false) await this.restoreFromCache()
    const { msk, authProvider, epoch } = this
    const credentialId = this.device.get().credentialId
    if (!msk && options?.restore !== false && !this.restoreSuppressed) {
      const retired = this.retiredSession()
      if (retired && this.sessionWritesInFlight === 0) return this.retiredRecovery(retired)
    }
    if (!msk || !authProvider || !credentialId) return undefined
    const record = await this.openingRecord(credentialId)
    if (this.sessionMoved(epoch, credentialId)) {
      await this.sessionSettled()
      return this.recoverFromCache(options)
    }
    if (!record?.l2Address) return undefined
    const slot = record.prfSlot ?? "first"
    return {
      authProvider,
      credentialId,
      pubkey: record.pubkey,
      passkeys: setOf(record),
      candidates: { [slot]: msk },
      preferredSlot: slot,
      hasPersistedSlot: false,
      candidateSource: "webauthn",
      expectedAddress: record.l2Address,
      authenticatorType: record.authenticatorType ?? "platform",
      ...(record.backup ? { backup: record.backup } : {}),
    }
  }

  private retiredRecovery({ credentialId, msk, record }: RetiredSession): RecoverResult {
    const slot = record.prfSlot ?? "first"
    return {
      authProvider: this.buildProvider(hexBytes(record.pubkey), credentialId, setOf(record)),
      credentialId,
      pubkey: record.pubkey,
      passkeys: setOf(record),
      candidates: { [slot]: msk },
      preferredSlot: slot,
      hasPersistedSlot: false,
      candidateSource: "webauthn",
      authenticatorType: record.authenticatorType ?? "platform",
      ...(record.backup ? { backup: record.backup } : {}),
      ...(record.usertag ? { usertag: record.usertag } : {}),
    }
  }

  clear(): void {
    this.epoch++
    this.msk = undefined
    this.authProvider = undefined
    this.restoring = undefined
    this.derivedKeys.clear()
  }

  lockOut(): void {
    this.clear()
    this.fence++
    this.restoreSuppressed = true
    this.retired = undefined
  }

  async findRetiredSession(): Promise<void> {
    this.retired = await findRetiredSession(this.device, this.rpId)
  }

  retiredSession(): RetiredSession | undefined {
    return this.retired && this.device.get().storageId === null ? this.retired : undefined
  }
}
