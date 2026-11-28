/**
 * The Page's engine: what a front builds once, from its platform and the resolved config. Every
 * session it opens shares it. It reaches the host only through `WalletPlatform`.
 */
import type { Fr } from "@aztec-labs/aztec.js/fields"
import type { Pace } from "@obsidion/core/cadence"
import type { ErrorCode } from "@obsidion/core/errors"
import type {
  PasskeyChoice,
  PasskeyCreation,
  PasskeyReach,
  PasskeyTypes,
  OxideEnvTuple,
  SignInRoute,
  SourceAccountKeys,
  SourceGenerationModule,
  SourceGenerationSession,
} from "@obsidion/core/types"
import type {
  AlphaAuthProvider,
  AlphaAuthService,
  ContractService,
  ContractServiceOptions,
  IContractServiceStorage,
  Network,
  ObsidionAccount,
  ObsidionWallet,
  RecoverPasskeyResult,
  RecoveryMetadata,
} from "@obsidion/sdk"
import type { Address, Chain, Hex, PublicClient, WalletClient } from "viem"
import type { RequestBroadcaster } from "../../xmtp/RequestBroadcaster"
import type { AccountRecord } from "../account/account"
import type { ProofSealer } from "../account/zkJwtProofs"
import type { IdentityView, WalletIdentity } from "../account/identity"
import {
  contractServiceFactory,
  manifestGate,
  openContractService,
} from "../runtime/contractService"
import { createProver, type Prover } from "../runtime/prover"
import { queries, type QueryFactory } from "../runtime/query"
import type { Task } from "../runtime/runtime"
import type { Service } from "../runtime/service"
import { createPageWallet, type PageWallet } from "../runtime/wallet"
import { openPageTasks, stopPageWallet } from "./pageLeave"
import { createClock } from "../store/clock"
import { openDatabase, type Database, type DatabaseBackend, type Write } from "../store/database"
import { memoryStore, type ReadonlyStore, type Store } from "../store/store"
import { createTurn, type Turn } from "../store/turns"
import type { Namespace, Session, SessionParts } from "../session/session"
import type { PaylinkLifecycleEvent } from "../paylinks/paylinkAnalytics"
import type { frontAskRules } from "../registration/askRules"
import type { IZkJwtProver } from "../../core/services/zkJwt"
import type { RecoveredCandidates } from "../../core/services/resolveRecoveredMsk"
import type { InstalledPasskey } from "../../oxide/passkeyCredentialByTag"
import type { PrimedReads } from "../../oxide/chainFacts"
import type { RetiredDatabase } from "../../core/migration/historicActivityImport"
import type { IStorageAdapter } from "../../core/storages/adapter"
import type { KnownDerivedKeyDomain } from "../../core/storages/derived-key-domains"
import type { OxideIdentityDeps } from "../../oxide/oxideIdentityGeneration"
import type { BoundedAuthKeys } from "../../oxide/oxideRegistration"
import { createOxideL1Reader } from "../../oxide/oxideRegistrationDeps"
import { MAX_PASSKEY_CANDIDATES } from "../../oxide/passkeyCredentialByTag"
import { readInstalledPasskeyKey, type InstalledKeyOutcome } from "../../oxide/installedPasskeyKey"
import type { FieldLike } from "../../oxide/oxideAccountKeys"
import { pageSponsors, type PageSponsors } from "../sponsorship/sponsorAccounts"
import {
  l1PublicClient,
  openPageChain,
  type PageChainConfig,
  type PageChainCore,
} from "./pageChain"
import { loadOxideGenerations } from "./oxideGenerations"

/** What a passkey attempt reports itself as: its ceremony, and the flow that asked for it. */
export interface PasskeyAttemptContext {
  ceremony: string
  flow?: string
}

/** How the front's passkey telemetry reads a result that is a refusal or a failure. */
export interface PasskeyAttemptReading {
  outcome: string
  reason?: string
}

/** One user's passkey attempt, as the front's telemetry reports it. */
export interface PasskeyAttempt<P extends PasskeyTypes = PasskeyTypes> {
  /**
   * Runs `fn` as this attempt, which ends when it settles. `own` scopes the passkey requests `fn`
   * makes to this attempt; `classify` reads a resolved value as a refusal or a failure.
   */
  run<T>(
    fn: (own: unknown) => Promise<T>,
    classify?: (result: T) => PasskeyAttemptReading | undefined,
  ): Promise<T>
  /** What a laptop's phone-route check answered: every later event of the attempt carries it. */
  notePhoneReach(reach: P["reach"]): void
  /** The user cancelled in the app. */
  userCancelled(): void
  /** A newer attempt replaced this one. */
  superseded(): void
  /** The screen that owned this attempt went away. */
  unmounted(): void
}

/** The front's passkey telemetry: each attempt it begins reports how its ceremony ended. */
export interface PasskeyTracker<P extends PasskeyTypes = PasskeyTypes> {
  begin(context: PasskeyAttemptContext): PasskeyAttempt<P>
}

/** How a backup passkey's sign-in that threw reads: cancelled, refused by the device, or failed. */
export type BackupPasskeyFailure = "cancelled" | "refused" | "failed"

/** A backup passkey the device refused, in the front's words. */
export interface BackupPasskeyRefusal {
  words: string
  /** The words say where to delete the passkey the attempt left on the device. */
  removalAdvice: boolean
}

/**
 * The front's passkey policy, which a ceremony gate asks before it holds a sheet, and how a
 * ceremony's failure reads. `P` names the policy's own terms, which the engine passes through
 * without reading them. `T` names the front's own tracker the same way.
 */
export interface PasskeyPolicy<
  P extends PasskeyTypes = PasskeyTypes,
  T extends PasskeyTracker<P> = PasskeyTracker<P>,
> {
  /** What a sign-in, a phone, or a failed probe says: no phone reach known, and no laptop creation. */
  unprobed: { reach: P["reach"]; creation: P["creation"] }
  /** Whether a laptop may start a creation, with what the browser said about reaching a phone. */
  mayStartLaptopCeremony(reach: P["reach"]): boolean
  /** The refusal of a creation on a laptop that cannot reach a phone. */
  phoneUnreachable(): Error
  /** The route a creation's pick asks for. */
  routeForChoice(choice: P["choice"]): SignInRoute
  /** The creation sheet's options for what the probes said, with the page's own reads taken now. */
  sheetOptions(input: {
    reach: P["reach"]
    creation: P["creation"]
    preferred?: P["choice"]
    refusals: number
  }): {
    options: readonly { id: P["choice"]; supported: readonly string[] }[]
    selected: P["choice"]
  }
  /** The user closed the passkey prompt, or it timed out, before it answered: nothing was signed. */
  isCancelled(error: unknown): boolean
  /** The passkey policy refused the ceremony, in words the screen shows: nothing was signed. */
  isRefusal(error: unknown): error is Error
  /** The front's passkey telemetry, which each passkey attempt begins with. */
  passkeyTelemetry: T
  /** How a backup passkey's sign-in that threw reads to the front's telemetry. */
  backupPasskeyOutcomeFor(error: unknown): BackupPasskeyFailure
  /** A passkey was saved on the device before the error: the account never lists it. */
  written(error: unknown): boolean
  /** The device's refusal of a backup passkey, in the front's words; undefined for any other error. */
  backupRefusal(error: unknown): BackupPasskeyRefusal | undefined
  /** A security key refused the backup passkey for want of PRF, which a phone's passkey has. */
  securityKeyWithoutPrf(error: unknown): boolean
  /** The backup passkey landed in the sign-up passkey's manager, which no retry moves it out of. */
  sameManagerRefused(error: unknown): boolean
  /** A passkey's bytes as base64url, the form its records keep its id and handle in. */
  base64Url(bytes: Uint8Array): string
  /** Renames the passkey whose base64url `userHandle` names it under `rpId`, where its manager allows. */
  rename(rpId: string, userHandle: string, name: string): void
  /** The manager a passkey made with this AAGUID is saved in; undefined where naming one would be a guess. */
  providerName(aaguid: string | undefined): string | undefined
  /** A non-empty list naming only physical transports: the shape a hardware key's creation reports. */
  isPhysicalOnly(transports: readonly string[] | undefined): boolean
  /** This device signs in as a laptop: its own manager answers first, a phone through a code. */
  onLaptop(): boolean
  /** This device runs Windows. */
  onWindows(): boolean
  /** The passkey manager extension this browser shows, by its id; "none" when it shows none. */
  extension(): string
  /**
   * A laptop sign-in that opened no wallet may be this computer's own synced copy answering with
   * the wrong key, unless the answer is known to be another device's.
   */
  macCopyMayBeWrong(answer: Pick<Observation, "attachment" | "recordAaguid"> | undefined): boolean
  /** The refusal of a ceremony an in-app browser cannot run; undefined for any other error. */
  inAppRefusal(error: unknown): PasskeyRefusalState | undefined
  /** The browser refused before its prompt could open, which a very quick cancel reads the same as. */
  blockedPrompt(error: unknown): boolean
  /** The laptop manager a creation refused for want of key material named; undefined otherwise. */
  noPrfManager(error: unknown): string | undefined
  /** The laptop refusal is Apple Passwords refusing on this computer, not a row withdrawn. */
  appleRefusedHere(error: unknown): boolean
  /** The keys a sign-in asks the user to choose between before any prompt; none for one key. */
  keyChoices(keys: readonly SignInKey[]): SignInKeyChoice[] | undefined
  /** The refusal when more than one candidate key was anchored: nothing was written. */
  ambiguousPasskey(): Error
  /** The refusal when no anchor named either candidate key: nothing was written. */
  noWalletForPasskey(): Error
  /** The device holds no passkey the request named, so it offered none: nothing was signed. */
  noCredential(error: unknown): boolean
  /** This device signs up as a phone: its own passkey manager makes the passkey. */
  onPhone(): boolean
  /** This browser can make and use passkeys. */
  supported(): boolean
}

/** The front's session holder, and its storage of the session a sign-out ends. */
/** `SessionHolder.saveIdentity`'s stage for a save with nothing to write beside the identity. */
export const STAGE_NOTHING = async (_w: Write): Promise<void> => {}

export interface SessionHolder {
  /** The namespace the device's pointers name: where the session's identity is saved. */
  activeNamespace(device: ReadonlyStore<unknown>): Namespace
  /** Stops the open session's tasks. */
  stopSession(): void
  /** Removes the session from every other rollup's database, and any copy an older build left. */
  clearSessionEverywhere(rollupVersion: string): Promise<void>
  /** Stages the device's session as signed out: the cached key alone when the pointers stay. */
  stageSignedOutKeys(w: Write, keepPointers: boolean): void
  /** The session over `account` that a sign-in hands off to: the page makes it current. */
  handOff(session: Session, account: ObsidionAccount): Session
  /** The committed account's record, read from the session that serves it. */
  signedInAccount(session: Session): AccountRecord
  /** Whether `session` still serves the account the device committed. */
  stillCommitted(session: CommittedSession): boolean
  /** Whether the device committed an account this page does not serve. */
  servesAnotherAccount(device: ReadonlyStore<unknown>): boolean
  /**
   * Saves the committed account's identity; it stops once `stillOwns` says the page moved on.
   * `stage` writes in the identity's transaction, on the committed namespace's database: a front
   * that drops it drops every rotation mark, so each caller names it, `STAGE_NOTHING` included.
   */
  saveIdentity(
    page: Session["page"],
    identity: WalletIdentity,
    stage: (w: Write) => Promise<void>,
    stillOwns?: () => boolean,
  ): Promise<void>
  /**
   * The identity a signed-in device holds: null when no passkey on it opened a wallet under
   * `rpId`, undefined while the identity loads or after it failed.
   */
  enteredIdentity(
    identity: IdentityView,
    passkeyMap: string | null,
    rpId: string,
  ): WalletIdentity | null | undefined
  /** Reloads the page when another tab switched the device to an account other than `l2Address`. */
  reloadIfSessionSwitched(session: Session, l2Address: string): boolean
}

/** How a source generation signs a passkey challenge. */
export type SourceSign = SourceAccountKeys["passkey"]["sign"]

/** The Aztec generations this build reads beside its own, each from its own bundle. */
export interface SourceGenerations {
  /** The bundle built for Aztec `major`, loaded once. */
  load(major: string): Promise<SourceGenerationModule>
  /**
   * Runs `step` with every passkey prompt of a source generation going through `wrap`. Runs share
   * one session's keys, so each step waits for the one before it.
   */
  withSigner<T>(wrap: (sign: SourceSign) => SourceSign, step: () => Promise<T>): Promise<T>
}

/**
 * Where a retired deployment is read: through a PXE of this release, or, on a rollup of another
 * Aztec generation, through that generation's session.
 */
export type SourceChain =
  | { kind: "pxe"; wallet: ObsidionWallet; account: ObsidionAccount }
  | { kind: "generation"; session: SourceGenerationSession }

/**
 * Opens the account's chain on `historic`, a retired tuple, from `active`, the account on this
 * rollup. The front opens it: another generation's session runs from that generation's own bundle.
 */
export type OpenSourceChain = (
  active: { wallet: ObsidionWallet; account: ObsidionAccount },
  current: OxideEnvTuple,
  historic: OxideEnvTuple,
) => Promise<SourceChain>

/**
 * The keys a retired rollup's account opens under: the session's secret key and passkey provider,
 * and the account's record with a provider for its root passkey, since an older network's account
 * derives from the identity's root key, whichever passkey the session holds.
 */
export interface SourceChainKeys {
  sessionKeys(): Promise<{ secretKey: Fr; authProvider: AlphaAuthProvider } | undefined>
  accountRecord(l2Address: string): Promise<RecoveryMetadata | undefined>
  providerFor(passkey: {
    credentialId: string
    pubkeyHex: string
    passkeys: readonly string[]
  }): AlphaAuthProvider
}

/** Where the front goes when the wallet leaves the page. */
export interface Navigation {
  /** Leaves for sign-in with a full reload. */
  leavePage(): Promise<void>
  /** Leaves for `path` with a full reload. */
  leaveTo(path: string): Promise<void>
}

/**
 * Moves between the front's screens, which a screen hands the flow it runs: `replace` swaps the
 * current entry, and `state` rides with the move.
 */
export type Navigate = (to: string, options?: { replace?: boolean; state?: unknown }) => void

/** What tells whether a session still serves the committed account: its namespace, and the front's device. */
export type CommittedSession = Pick<Session, "namespace"> &
  (SessionParts extends { device: infer D } ? { device: D } : unknown)

/** This tab's stash, which outlives its reload; it throws where the tab has no storage. */
export interface TabStash {
  get(key: string): string | null
  set(key: string, value: string): void
  remove(key: string): void
}

/**
 * The device's key-value store over the wallet database. A read answers at once, from the copy a
 * write updates at once; a commit resolves once its write is saved.
 */
export interface WalletKeyValue {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
  commitItem(key: string, value: string): Promise<void>
  /** Writes every pair at once; a null value removes its key. */
  commitTransaction(ops: readonly (readonly [key: string, value: string | null])[]): Promise<void>
}

/** The committed account's storage, and the databases this device kept for earlier rollups. */
export interface AccountStorage extends IStorageAdapter {
  /** Each other rollup's database, read through `read`; a database it cannot read fails the read. */
  readOtherDatabases<T>(read: (db: RetiredDatabase) => T): Promise<T[]>
}

/** Locks every tab of the device shares, by name. */
export interface DeviceLocks {
  /** Runs `fn` once it holds `name`, after any other holder lets go. */
  hold<T>(name: string, fn: () => Promise<T>): Promise<T>
  /** Runs `fn` holding `name` when no one else holds it; otherwise runs it at once with `held` false. */
  holdIfFree<T>(name: string, fn: (held: boolean) => Promise<T>): Promise<T>
}

/**
 * The device's stash, kept across its tabs and read before any wallet database opens. Where the
 * device has no storage it reads nothing and keeps nothing; a write it refuses throws.
 */
export interface DeviceStash {
  get(key: string): string | null
  set(key: string, value: string): void
  remove(key: string): void
}

/** How the front shows a failure, and the errors its screens tell apart. */
export interface PlatformErrors {
  /** Reports a logout that failed; `retry` runs the failed step again. */
  logoutFailed(error: unknown, retry?: () => void): void
  /** The session changed while the work ran: a commit, a sign-out, or another tab's. */
  sessionChanged(): Error
  /** The asserted passkey derives a different account than the one the claim was started with. */
  passkeyMismatch(): Error
  /** Shows a failure the user can report; `context` names the step, as in "registration:fund". */
  report(
    error: unknown,
    context: string,
    options?: { title?: string; message?: string; retry?: { label: string; run: () => void } },
  ): void
  /** Shows a known failure in the front's own words, with nothing to report. */
  notice(notice: { title: string; message: string }): void
  /** Sends a bug report with the device's details; whether the reports took it. */
  send(report: { title: string; message: string; context: string }): Promise<boolean>
  /** The words a failure shows, with the front's fallback for one it has no words for. */
  message(error: unknown): string
  /** A `WalletError`'s words, its data filled in; undefined for any other error. */
  words(error: unknown): string | undefined
}

/** How the front sends a payment request between contacts. */
export interface PlatformMessaging {
  /** A broadcaster over the front's live sender, or null while it cannot send. */
  broadcaster(): RequestBroadcaster | null
  /** The code a send fails with while the front cannot send. */
  unavailableCode(): ErrorCode
}

/** An analytics event's properties: flat values only. */
export type TelemetryProps = Record<string, string | number | boolean | undefined>

/** What the front reports of the wallet's work. */
export interface PlatformTelemetry {
  /** Hears a key's commit: a backup passkey's sign-in reports that it succeeded. */
  keyCommitted(key: { credentialId: string; pubkey: string }): void
  /** Sends a product event. */
  event(name: string, props?: TelemetryProps): void
  /** Sends a signup funnel event, with the visit's landing attribution where the front adds it. */
  onboardingEvent(name: string, props?: TelemetryProps): void
  /** Whether the user's consent lets product events leave the device. */
  analyticsEnabled(): boolean
  /** Sends a payment link's lifecycle event, on its own route, when analytics is on. */
  paylinkEvent(event: PaylinkLifecycleEvent): void
  /** Reports the first page a visitor with no account sees in a tab, once per tab. */
  landing(page: string): void
  /** The analytics code a failure reports under. */
  failureCode(error: unknown): string
  /** True the first time this tab asks for `name`, and false after. */
  firstInTab(name: string): boolean
  /** True the first time this page asks for `key`, and false after. */
  firstInPage(key: string): boolean
  /** A stopwatch: each call returns the milliseconds since the last, or since it started. */
  lapTimer(): () => number
  /** Names the flow the passkey signatures report under until the returned release runs. */
  signingFlow(flow: string): () => void
  /**
   * A backup passkey's sign-in ended as `outcome`. The first end its facts record is the one
   * reported.
   */
  backupSignIn(outcome: BackupSignInOutcome, facts: BackupSignInFacts): void
}

/** A golden ticket's proof, which a signup from a payment link spends the link's ticket with. */
export interface GoldenTicketProver {
  /** Loads the circuit and the prover ahead of the proof, which needs the passkey's owner. */
  warm(): Promise<void>
  prove(inputs: Record<string, unknown>): Promise<{ proof: Uint8Array; publicInputs: string[] }>
}

/** The circuits the front proves in its own runtime. */
export interface PlatformProvers {
  /** An email-locked payment link's zkJWT. */
  zkJwt: IZkJwtProver
  goldenTicket: GoldenTicketProver
}

/** How the front signs the user in with Google for an ID token. */
export interface GoogleSignIn {
  /**
   * Google's ID token for the account the user picks, its `nonce` claim set to `nonce`.
   * `loginHint` pre-selects an account; the token is checked whichever account comes back.
   * Rejects with {@link GoogleSignInCancelled} when the user backs out or `signal` aborts.
   */
  idToken(request: {
    nonce: string
    clientId: string
    loginHint?: string
    signal?: AbortSignal
  }): Promise<string>
}

/** The sign-in ended without a token because the user backed out, not because anything failed. */
export class GoogleSignInCancelled extends Error {
  constructor() {
    super("Google sign-in was cancelled")
    this.name = "GoogleSignInCancelled"
  }
}

/** A remembered account for the sign-in screen: a record that opens a wallet and names the tag it claimed. */
export type RememberedAccount = {
  credentialId: string
  /** Raw 64-byte `x‖y` as lowercase hex without `0x`, the candidate form a pinned sign-in takes. */
  pubkeyHex: string
  l2Address: string
  usertag: string
  /** The row's passkey opens the wallet through its envelope, so the screen can label it. */
  backup: boolean
}

/** A key of an account's set as a sign-in's choice reads it. */
export type SignInKey = {
  credentialId: string
  /** Opens the wallet through its envelope; the sign-up key derives it. */
  backup: boolean
  /** The provider this device recorded for the key, when it holds a record. */
  aaguid?: string
  /** When this device last opened the wallet with the key. */
  usedAt?: number
}

/** One option of a sign-in's key choice; `provider` only where the device knows it. */
export type SignInKeyChoice = {
  credentialId: string
  label: string
  provider?: string
  lastUsed?: true
}

/** A passkey refusal as a card shows it: the error's name and the words for it. */
export type PasskeyRefusalState = { name: string; message: string }

/** The 1Password advice a refusal adds on Windows: use its browser extension, or install it. */
export type ExtensionAdvice = "use" | "install"

/** A refusal whose verdict picks the copy for a record mismatch. */
export type RouteRefusal = PasskeyRefusalState & {
  /** A record mismatch's verdict, so the card picks the copy and whether "try again" is offered. */
  verdict?: MismatchVerdict
  /** The browser's own error, sent when the user reports the refusal. */
  cause?: unknown
  /** The error said a passkey was written before it, so the card links the cleanup entry. */
  leftover?: boolean
  /**
   * The refusal is for want of key material on Windows, where this computer answered, so the card
   * adds the way to 1Password's browser extension, in the wording named.
   */
  extensionAdvice?: ExtensionAdvice
  /** Apple Passwords was refused on this computer, so the card links the docs entry that says why. */
  appleRefusedHere?: boolean
  /** The passkey was saved on this computer where only Chrome can keep one, so the card names Chrome. */
  chromeAdvice?: boolean
  /** The creation route that was refused and the reach the gate probed, so the card can offer the phone. */
  route?: SignInRoute
  reach?: PasskeyReach
  /** A sign-in miss that may be this Mac's own copy returning the wrong key: the phone leads. */
  macPhone?: boolean
  /** A sign-in miss the Apple bug may explain, so the card suggests a macOS update. */
  macUpdate?: boolean
}

/**
 * A key of a wallet's set, with the device's record that opens the wallet with it, when it holds
 * one, as a sign-in names the key. `K` is the front's record of a key.
 */
export type WalletKey<K = unknown> = { pubkeyHex: string; record?: K }

/**
 * A passkey's record in the front's identity map, as a reader sees it. `userHandle` is the
 * passkey's `user.id`, base64url, from its creation. `securityKey` is the creation driver's
 * verdict, kept apart from `authenticatorType`, which every sign-up record writes as platform.
 * `backupEligible` is the authenticator's flag, from creation or, for a passkey this device did not
 * create, its first prompt here; false means the passkey lives on one device.
 */
export type StoredRecoveryMetadata = RecoveryMetadata & {
  userHandle?: string
  securityKey?: true
  backupEligible?: boolean
}

/** What the device recorded of the authenticator holding a passkey, and when it last opened a session. */
export type AuthenticatorRecord = Pick<
  StoredRecoveryMetadata,
  "prfAaguid" | "authenticatorType" | "securityKey" | "transports" | "inferredTransports"
> & { usedAt?: number }

/**
 * The front's map of the passkeys this device opened wallets with, read from the device's stored
 * `map`. `K` names the front's own record of a key, which the engine passes through.
 */
export interface IdentityMap<K = unknown> {
  /** The accounts the sign-in screen offers under `rpId`. */
  candidates(map: string | null, rpId: string): RememberedAccount[]
  /** The same rows from the device's other rollups, roots only. */
  retiredCandidates(rpId: string): Promise<RememberedAccount[]>
  /** The tag the device's record for `credentialId` names under `rpId`. */
  usertagFor(map: string | null, rpId: string, credentialId: string): string | undefined
  /** The keys of the set `credentialId`'s record names, in its order, when it opens a wallet. */
  walletKeysFor(map: string | null, rpId: string, credentialId: string): WalletKey<K>[] | undefined
  /** The authenticator the device recorded for the passkey holding `pubkeyHex`. */
  authenticatorFor(map: string | null, pubkeyHex: string): AuthenticatorRecord | undefined
  /** What the device's record for `credentialId` says of its passkey's backups. No RP. */
  backupRecordFor(
    map: string | null,
    credentialId: string,
  ):
    | Pick<StoredRecoveryMetadata, "backupEligible" | "securityKey" | "backup" | "passkeySet">
    | undefined
  /** The backup passkey the device's records keep for the account at `l2Address` under `rpId`. */
  accountBackupFor(
    map: string | null,
    rpId: string,
    l2Address: string,
  ): { pubkeyHex: string; credentialId: Hex; envelope: Hex } | undefined
  /** Whether any passkey on the device opened a wallet under `rpId`. */
  hasOpeningBreadcrumb(map: string | null, rpId: string): boolean
  /** The base64url user handle the device's record for `credentialId` keeps under `rpId`. */
  userHandleFor(map: string | null, rpId: string, credentialId: string): string | undefined
  /** Records `usertag` as the tag of the device's record for `credentialId` under `rpId`. */
  rememberUsertag(
    database: Database,
    rpId: string,
    credentialId: string,
    usertag: string,
  ): Promise<void>
}

/**
 * What a record-anchored mismatch means for the UI. `wrong-key` is a certain wrong key on this
 * computer — a `this-device` answer whose bound slot was evaluated and still did not derive the
 * recorded address; `not-reproduced` is the weaker "this attempt didn't open it", the copy a re-run
 * or another device may still fix.
 */
export type MismatchVerdict = "wrong-key" | "not-reproduced"

/** Which device answered and its class, kept beside a recovery result the plain result drops. */
export type Observation = {
  credentialId: string
  attachment?: "platform" | "cross-platform"
  /** The provider this device's record names for the credential, when it holds one. */
  recordAaguid?: string
}

/** How a backup passkey's sign-in ended. */
export type BackupSignInOutcome = "succeeded" | "failed" | "cancelled" | "refused"

/** Where a backup passkey answered a sign-in: entering the wallet, or unlocking a signed-in page. */
export type BackupSignInRoute = "enter" | "unlock"

/**
 * What the backup sign-in event may learn about the passkey that answered: never the PRF output, the
 * envelope or the assertion.
 */
export interface BackupSignInFacts {
  /** Whether the answering passkey can be backed up, once an assertion answered. */
  backupEligible?: boolean
  /** The provider this browser's record names for the passkey, when it holds one. */
  aaguid?: string
  route?: BackupSignInRoute
  /** Set once the sign-in reported its end. One facts object stands for one sign-in. */
  ended?: true
}

/**
 * A recovery result plus the observation the screens read to diagnose a miss, and, when the key
 * opened the wallet through its envelope, the account and envelope its record keeps and the facts
 * the backup sign-in event reports.
 */
export type RecoverResult = RecoverPasskeyResult & {
  observed?: Observation
  backup?: RecoveryMetadata["backup"]
  backupFacts?: BackupSignInFacts
  /**
   * The record's key set when the chain's list has moved past it (a backup added on another
   * browser): the record still picks the key, by this set and `expectedAddress`; `passkeys` is the
   * chain's, the entry derives under it, and the record is rewritten to it.
   */
  staleSet?: readonly string[]
  /** The tag a retired rollup's record names for the credential: a hint, never trusted. */
  usertag?: string
}

/**
 * A tag's account and the keys L1 lists for it, for a sign-in pinned to that account: the
 * answering credential is matched against the keys, never trusted. `l2Address` is diagnostic only;
 * the anchors name the address.
 */
export type AccountPasskeys = {
  account: Address
  l2Address?: string
  keys: readonly InstalledPasskey[]
  /** The credential the user chose among `keys`: the prompt names only it. */
  chosen?: string
}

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
  /** The name the passkey's user handle carries, a hint for reading its account on L1. */
  userHandle?: string
  /** `passkeys` is the account's whole key set when the caller read it beside `pubkey`. */
  settle: (
    pubkey?: string,
    attempt?: AbortSignal,
    passkeys?: readonly string[],
  ) => Promise<RecoverResult>
  /** Settle against an account's installed keys, as `adoptAccountPasskey` does, with no new prompt. */
  adopt: (account: AccountPasskeys) => Promise<RecoverResult>
}

export type BeginRecoveryResult = RecoverResult | UnsettledRecovery

export const isUnsettled = (result: BeginRecoveryResult): result is UnsettledRecovery =>
  "settle" in result

/**
 * What a passkey sign-in asks of the front's auth service beyond `AlphaAuthService`: the device's
 * record, the cached key, the recovery ceremony and its settle, the adoption of an account's key,
 * the verdict on a mismatch, a provider for a settled key, and the records the session was loaded
 * for.
 */
export interface SignInAuth extends AlphaAuthService {
  readonly device: ReadonlyStore<{ passkeyMap: string | null }>
  recoverFromCache(options?: { restore?: boolean }): Promise<RecoverResult | undefined>
  beginRecovery(
    request?:
      | string
      | {
          credentialId?: string
          discover?: boolean
          chosen?: boolean
          signal?: AbortSignal
          own?: unknown
          phone?: boolean
          unlock?: boolean
        },
  ): Promise<BeginRecoveryResult>
  adoptAccountPasskey(
    hint: AccountPasskeys & { signal?: AbortSignal; own?: unknown; phone?: boolean },
  ): Promise<RecoverResult>
  mismatchVerdict(recovered: RecoverResult): MismatchVerdict
  providerFor(passkey: {
    credentialId: string
    pubkeyHex: string
    passkeys: readonly string[]
    signal?: () => AbortSignal | undefined
  }): AlphaAuthProvider
  recordsStale(): boolean
  markRecordsStale(): void
  sessionAddress(): Promise<string | undefined>
  sessionHeld(generation: number): boolean
}

/** What a passkey signup asks of the front's auth service beyond `AlphaAuthService`. */
export interface SignupAuth extends AlphaAuthService {
  /** The snapshot the creation sheet decided from and the option picked, for the creation that follows at once. */
  useLaptopCreation(creation: PasskeyCreation, choice?: PasskeyChoice): void
  /** The credential this origin opens `l2Address`'s wallet with, if one was recorded. */
  rootCredentialId(l2Address?: string): Promise<string | undefined>
  /** What this page's creation of the passkey learned of where it lives, before any record. */
  createdFacts(credentialId: string): { securityKey: boolean; backupEligible?: boolean }
}

/** What the front's auth service puts on the errors a sign-in ends in. */
export interface AuthErrors {
  /** A stored-address mismatch's verdict. */
  mismatchVerdict(error: unknown): MismatchVerdict | undefined
  /** The observation a recovery's error carries. */
  observed(error: unknown): Observation | undefined
  /** The hinted key is not one the assertion's signature recovers to. */
  isHintedKeyMismatch(error: unknown): boolean
  /** The session key this device recorded is not the one its passkey signs with: no retry signs. */
  isSignerKeyMismatch(error: unknown): boolean
}

/** A signing client over the front's connected L1 wallet, on the chain a call asked for. */
export interface L1Clients {
  walletClient: WalletClient
  account: Hex
  chain: Chain
}

/** The front's connected L1 wallet, and how the failures of its calls read. */
export interface PlatformL1Wallet {
  /** A signing client on `chainId`, sending from `from` or the wallet's account. */
  clients(chainId: number, from?: Hex): Promise<L1Clients>
  /** The wallet disconnected during the call. */
  isDisconnect(error: unknown): boolean
  /** The user refused the call in the wallet. */
  isRejection(error: unknown): boolean
  /** The wallet is on another chain than the call asked for. */
  isWrongNetwork(error: unknown): boolean
  /** The front refused the call while its wallet prompt was already open. */
  isPromptOpen(error: unknown): boolean
}

/** The origins a shared link opens on. */
export interface LinkOrigins {
  /** The page's origin: a full link opens on it, and so does a short one the apex doesn't route. */
  origin: string
  /** Whether the zk.money apex routes short links. */
  linkHost: boolean
  /** Whether this build opens and makes email-locked links. */
  emailLocked: boolean
  /** E2e builds only: the seconds a new link's claim waits after its funding, in place of the default. */
  claimGraceSeconds?: bigint
  /** The origin a request link opens on, while the apex doesn't route short links. */
  requestOrigin(network: Network): string
}

/** Progress of one L1 submission. */
export type L1ExitStage = "signing" | "awaiting-browser" | "confirming"

/** Who an L1 transaction pays and how it reaches L1. */
export interface L1ExitChannel {
  /** Receives the recovered funds, the deposit fee on a self-sweep, or a finalize's relayer tip. */
  target: Address
  sendTransaction: (to: Address, data: Hex) => Promise<Hex>
  /** False on a reverted transaction. */
  waitForReceipt: (hash: Hex) => Promise<boolean>
}

/** What a helper page shows and pays: the front's other way to put a transaction on L1. */
export interface HelperPageChannelParams {
  /** Who the transaction pays. */
  destination: Address
  /** The only account the helper page may pay from. */
  from?: Address
  chainId: number
  /** The page's own client: the helper page's wallet is not ours to poll. */
  publicClient: PublicClient
  /** The helper page's summary. */
  display: { title: string; lines: [string, string][] }
  onHelperOpened?: (submitUrl: string) => void
  onStage?: (stage: L1ExitStage) => void
}

/** A prepared transaction a helper page sends, as given, from the user's own wallet. */
export interface HelperPageTransfer {
  /** `from` makes the helper page refuse any other account. */
  tx: { from?: Hex; to: Hex; data: Hex; value?: Hex; chainId: number }
  /** The helper page's summary. */
  display: { title: string; lines: [string, string][] }
  /** Called with the helper page's URL once it opened: orientation, and the manual fallback. */
  onHelperOpened?: (submitUrl: string) => void
  timeoutMs?: number
  /**
   * Runs each time the helper page asks to send, right before it opens the wallet. Resolving in
   * time approves that send; rejecting, or not settling in time, refuses it. Until one send is
   * approved every rejection means nothing was sent; after one, every rejection is unresolved.
   */
  recheck?: () => Promise<void>
  /**
   * Runs once `recheck` passed in time, with the transfer's submission id, so a caller can durably
   * record that a send may follow; the approval waits for it, and a rejection refuses that send.
   */
  beforeApprove?: (submission: string) => Promise<void>
}

/** How the front puts an L1 transaction the user signs on chain. */
export interface L1Exits {
  /** Whether a helper page submits it, from a wallet the front cannot reach itself. */
  viaHelperPage(): boolean
  /** The connected wallet's channel: it pays the gas and is itself the destination. */
  walletChannel(opts: {
    /** Pins the signing account to the front's selection. */
    from?: Hex
    onStage?: (stage: L1ExitStage) => void
  }): Promise<L1ExitChannel>
  /** The helper page's channel: any account submits, and only `destination` is paid. */
  helperPageChannel(params: HelperPageChannelParams): L1ExitChannel
  /** Hands `transfer` to the helper page; resolves with the hash its wallet reports. */
  helperPageTransfer(transfer: HelperPageTransfer): Promise<Hex>
  /** An approved helper page send reported no hash: its wallet may still send it. */
  isTransferUnresolved(error: unknown): boolean
  /** The helper page refused the transfer before anything was sent, in words a sheet shows. */
  isTransferRefused(error: unknown): error is Error
}

/** What a front gives the engine: each field is a capability of its host. */
export interface WalletPlatform {
  /** The wallet database's backend. */
  databaseBackend: DatabaseBackend
  /** Where the contract service keeps its artifact memo. */
  contractStorage: IContractServiceStorage
  /** Whether the wallet is shown: the page's polls pause while it is not. */
  visible: ReadonlyStore<boolean>
  /** Every poll on outside state waits on it; a test world wakes it. */
  pace: Pace
  /** Wall time, ms epoch. */
  now: () => number
  /** When the page started, ms epoch. */
  startedAt: number
  passkey: PasskeyPolicy
  session: SessionHolder
  navigation: Navigation
  storage: {
    tabStash: TabStash
    deviceStash: DeviceStash
    wallet: WalletKeyValue
    account: AccountStorage
    locks: DeviceLocks
  }
  generations: SourceGenerations
  /**
   * Opens the account's chain on a retired deployment: through the node `page`'s profile names for
   * it, under `auth`'s keys.
   */
  sourceChainOpener(page: Session["page"], auth: SourceChainKeys): OpenSourceChain
  /** Starts the backend a local refund proves on; later calls share the first start. */
  startProver(): Promise<unknown>
  errors: PlatformErrors
  telemetry: PlatformTelemetry
  messaging: PlatformMessaging
  provers: PlatformProvers
  googleSignIn: GoogleSignIn
  /** Seals an account's proofs under its key for `domain`, so only that account opens them. */
  proofSealer(
    auth: Pick<AlphaAuthService, "getDerivedKey">,
    domain: KnownDerivedKeyDomain,
  ): ProofSealer
  links: LinkOrigins
  identityMap: IdentityMap<SignInKey>
  authErrors: AuthErrors
  l1Wallet: PlatformL1Wallet
  l1: L1Exits
  /** What this build asks a registration to deposit, and the quote and admission rules over it. */
  registrationAsks: ReturnType<typeof frontAskRules>
}

/** What the page's sign-in and signup read of the resolved config, beside its chain's. */
export interface PageIdentityConfig extends PageChainConfig {
  /** The relying party the device's passkeys are scoped to. */
  rpId: string
  /** The account-service a signup reserves its tag with and a sign-in asks for the names it claimed. */
  accountServiceUrl: string
  /** account-service runs without its attestation gate: the wallet neither asks it for a reservation nor confirms one. */
  accountServiceTestMode: boolean
}

/** The resolved config the page's engine reads. */
export interface PageConfig extends PageIdentityConfig {
  /** What the page's contract service is built from. */
  contractServiceOptions: ContractServiceOptions
}

/**
 * A page exit: `leaving` from its sign-out, `stopping` once that commits and the page's PXE stops,
 * up to the reload, and `stuck` when that shutdown failed.
 */
export type Leaving = "no" | "leaving" | "stopping" | "stuck"

/** The engine's page: every session it opens shares it. */
export interface Page extends PageWallet {
  /** The host the page was built on: the capabilities that differ between fronts. */
  platform: WalletPlatform
  database: Database
  visible: ReadonlyStore<boolean>
  /** Every poll on outside state waits on it; a test world wakes it. */
  pace: Pace
  /** Every remote value of the page, read at its pace while the page is visible. */
  query: QueryFactory
  /** Wall time, ms epoch: every clock and task of the page reads it. */
  now: () => number
  /** Wall time each second, ticking while a countdown reads it. */
  seconds: ReadonlyStore<number>
  /** Wall time every 30 s, for selectors: request expiry, stuck clocks, elapsed waits. */
  wallClock: ReadonlyStore<number>
  /** Set by a page exit that writes its sign-out first: the gates hold until the page goes. */
  leaving: Store<Leaving>
  /** The page's own tasks, which outlive every session: `leave` ends a page exit. */
  tasks: { leave: Task }
  /** Runs the page's task now, or after its run in flight. */
  wake(task: Task): Promise<void>
  /** When this page became the active one: the interrupted-operations sweep ends what started before. */
  activeSince: Store<number>
  /** The one prover every proof of the page goes through: user flows go before background proofs. */
  prover: Prover
  contractService: Service<ContractService>
  /** Fails on a mainnet manifest the contract service refused. */
  manifestGate: Service<true>
  /** Every registration session and tick of the page's sessions, one at a time. */
  registrationTurn: Turn
  /** The resolved config the page was opened over. */
  config: PageIdentityConfig
  /** The page's chain core: its manifest facts, L1 clients, node generations and oxide env. */
  chain: PageChainCore
  /** Who pays each sponsored batch, over the auth service of the session it runs in. */
  sponsors: PageSponsors
  /** The identity generations an account resolves over: this rollup's ClaimFPC catalog and the retired rollups the manifest names. */
  oxideGenerations(
    wallet: ObsidionWallet,
    contractService: ContractService,
  ): Promise<OxideIdentityDeps>
  /** At most `MAX_PASSKEY_CANDIDATES` of `account`'s installed passkey keys, with its total count. */
  readAuthKeys(account: Address): Promise<BoundedAuthKeys>
  /** Which of a signature's possible keys the passkey's L1 account installed, read over the page's L1 client. */
  readInstalledPasskeyKey(
    masterKeys: readonly FieldLike[],
    pubkeyCandidates: readonly string[],
    deps: Omit<Parameters<typeof readInstalledPasskeyKey>[2], "reader">,
  ): Promise<InstalledKeyOutcome>
}

/**
 * The page over `platform` and `config`. `primed`: the demo's fixtures, read in place of the
 * manifest.
 */
export function openPage(platform: WalletPlatform, config: PageConfig, primed?: PrimedReads): Page {
  const { pace, visible, now } = platform
  const database = openDatabase(platform.databaseBackend)
  const query = queries({ pace, visible, now })
  const wallet = createPageWallet({
    contractService: contractServiceFactory({
      network: config.network,
      storage: platform.contractStorage,
      options: config.contractServiceOptions,
    }),
  })
  const contractService = openContractService({
    wallet: wallet.wallet,
    options: config.contractServiceOptions,
    // Every sponsored rail here pays through the ClaimFPC, which each registers itself.
    registerSponsorFpc: false,
  })
  const chain = openPageChain(
    config,
    { query, database, client: () => l1PublicClient(config) },
    config.contractServiceOptions.resolveClassArtifact,
    primed,
  )
  const leaving = memoryStore<Leaving>("no")
  return {
    platform,
    database,
    visible,
    pace,
    query,
    now,
    seconds: createClock(1000, now),
    wallClock: createClock(30_000, now),
    leaving,
    ...openPageTasks({
      database,
      leaving,
      stopPxe: () => stopPageWallet(wallet),
      platform,
      visible,
      pace,
      now,
    }),
    // The host sets it once the page is the active one; until then the page's start stands.
    activeSince: memoryStore(platform.startedAt),
    prover: createProver({ now }),
    ...wallet,
    contractService,
    manifestGate: manifestGate(contractService),
    registrationTurn: createTurn(),
    config,
    chain,
    sponsors: pageSponsors(platform.errors),
    oxideGenerations: (wallet, contractService) =>
      loadOxideGenerations(wallet, contractService, { chain }),
    readAuthKeys: (account) =>
      createOxideL1Reader(chain.l1Client()).readAuthKeysCounted(account, MAX_PASSKEY_CANDIDATES),
    readInstalledPasskeyKey: (masterKeys, pubkeyCandidates, deps) =>
      readInstalledPasskeyKey(masterKeys, pubkeyCandidates, {
        ...deps,
        reader: createOxideL1Reader(chain.l1Client()),
      }),
  }
}
