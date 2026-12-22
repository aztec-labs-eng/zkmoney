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
import type { AccountRecord } from "../account/account"
import type { IdentityView, WalletIdentity } from "../account/identity"
import { createFpcRefuelCursors, type FpcRefuelCursors } from "../fees/fpcRefuelCursors"
import { createPaidClaims, type PaidClaims } from "../messaging/paidClaims"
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
import type { RecoveredCandidates } from "../../core/services/resolveRecoveredMsk"
import type { InstalledPasskey } from "../../oxide/passkeyCredentialByTag"
import type { PrimedReads } from "../../oxide/chainFacts"
import type { RetiredDatabase } from "../../core/migration/historicActivityImport"
import type { IStorageAdapter } from "../../core/storages/adapter"
import type { OxideIdentityDeps } from "../../oxide/oxideIdentityGeneration"
import type { BoundedAuthKeys } from "../../oxide/oxideRegistration"
import { createOxideL1Reader } from "../../oxide/oxideRegistrationDeps"
import { MAX_PASSKEY_CANDIDATES } from "../../oxide/passkeyCredentialByTag"
import { readInstalledPasskeyKey, type InstalledKeyOutcome } from "../../oxide/installedPasskeyKey"
import { recoveryLogs, type RecoveryLogs } from "../recovery/recoveryLogs"
import type { FieldLike } from "../../oxide/oxideAccountKeys"
import type { IXmtpSender } from "../../xmtp/types"
import { pageSponsors, type PageSponsors } from "../sponsorship/sponsorAccounts"
import {
  CHAIN_READS_PREFIX,
  PAYER_PREFIX,
  l1PublicClient,
  openPageChain,
  type PageChainConfig,
  type PageChainCore,
} from "./pageChain"
import { loadOxideGenerations } from "./oxideGenerations"

export interface PasskeyAttemptContext {
  ceremony: string
  flow?: string
}

export interface PasskeyAttemptReading {
  outcome: string
  reason?: string
}

export interface PasskeyAttempt<P extends PasskeyTypes = PasskeyTypes> {
  run<T>(
    fn: (own: unknown) => Promise<T>,
    classify?: (result: T) => PasskeyAttemptReading | undefined,
  ): Promise<T>
  noteSheet(sheet: { reach: P["reach"]; choice?: P["choice"] }): void
  userCancelled(): void
  superseded(): void
  unmounted(): void
}

export interface PasskeyTracker<P extends PasskeyTypes = PasskeyTypes> {
  begin(context: PasskeyAttemptContext): PasskeyAttempt<P>
}

export type BackupPasskeyFailure = "cancelled" | "refused" | "failed"

export interface PasskeyPolicy<
  P extends PasskeyTypes = PasskeyTypes,
  T extends PasskeyTracker<P> = PasskeyTracker<P>,
> {
  unprobed: { reach: P["reach"]; creation: P["creation"] }
  mayStartLaptopCeremony(reach: P["reach"]): boolean
  phoneUnreachable(): Error
  routeForChoice(choice: P["choice"]): SignInRoute
  sheetOptions(input: {
    reach: P["reach"]
    creation: P["creation"]
    preferred?: P["choice"]
    refusals: number
  }): {
    options: readonly { id: P["choice"]; supported: readonly string[] }[]
    selected: P["choice"]
  }
  isCancelled(error: unknown): boolean
  passkeyTelemetry: T
  backupPasskeyOutcomeFor(error: unknown): BackupPasskeyFailure
  written(error: unknown): boolean
  base64Url(bytes: Uint8Array): string
  rename(rpId: string, userHandle: string, name: string): void
  providerName(aaguid: string | undefined): string | undefined
  isPhysicalOnly(transports: readonly string[] | undefined): boolean
  onLaptop(): boolean
  onWindows(): boolean
  extension(): string
  macCopyMayBeWrong(answer: Pick<Observation, "attachment" | "recordAaguid"> | undefined): boolean
  inAppRefusal(error: unknown): PasskeyRefusalState | undefined
  blockedPrompt(error: unknown): boolean
  keyChoices(keys: readonly SignInKey[]): SignInKeyChoice[] | undefined
  noCredential(error: unknown): boolean
  onPhone(): boolean
  supported(): boolean
}

export const STAGE_NOTHING = async (_w: Write): Promise<void> => {}

export interface SessionHolder {
  activeNamespace(device: ReadonlyStore<unknown>): Namespace
  stopSession(): void
  clearSessionEverywhere(): Promise<void>
  stageSignedOutKeys(w: Write, keepPointers: boolean): void
  handOff(session: Session, account: ObsidionAccount): Session
  signedInAccount(session: Session): AccountRecord
  stillCommitted(session: CommittedSession): boolean
  servesAnotherAccount(device: ReadonlyStore<unknown>): boolean
  saveIdentity(
    page: Session["page"],
    identity: WalletIdentity,
    stage: (w: Write) => Promise<void>,
    stillOwns?: () => boolean,
  ): Promise<void>
  enteredIdentity(
    identity: IdentityView,
    passkeyMap: string | null,
    rpId: string,
  ): WalletIdentity | null | undefined
  reloadIfSessionSwitched(session: Session, l2Address: string): boolean
}

export type SourceSign = SourceAccountKeys["passkey"]["sign"]

export interface SourceGenerations {
  load(major: string): Promise<SourceGenerationModule>
  withSigner<T>(wrap: (sign: SourceSign) => SourceSign, step: () => Promise<T>): Promise<T>
}

export type SourceChain =
  | { kind: "pxe"; wallet: ObsidionWallet; account: ObsidionAccount }
  | { kind: "generation"; session: SourceGenerationSession }

export type OpenSourceChain = (
  active: { wallet: ObsidionWallet; account: ObsidionAccount },
  current: OxideEnvTuple,
  historic: OxideEnvTuple,
) => Promise<SourceChain>

export interface SourceChainKeys {
  sessionKeys(): Promise<{ secretKey: Fr; authProvider: AlphaAuthProvider } | undefined>
  accountRecord(l2Address: string): Promise<RecoveryMetadata | undefined>
  providerFor(passkey: {
    credentialId: string
    pubkeyHex: string
    passkeys: readonly string[]
  }): AlphaAuthProvider
}

export interface Navigation {
  leavePage(): Promise<void>
  leaveTo(path: string): Promise<void>
}

export type Navigate = (to: string, options?: { replace?: boolean; state?: unknown }) => void

export type CommittedSession = Pick<Session, "namespace"> &
  (SessionParts extends { device: infer D } ? { device: D } : unknown)

export interface TabStash {
  get(key: string): string | null
  set(key: string, value: string): void
  remove(key: string): void
}

export interface WalletKeyValue {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
  commitItem(key: string, value: string): Promise<void>
  commitTransaction(ops: readonly (readonly [key: string, value: string | null])[]): Promise<void>
}

export interface AccountStorage extends IStorageAdapter {
  readOtherDatabases<T>(read: (db: RetiredDatabase) => T): Promise<T[]>
}

export interface DeviceLocks {
  hold<T>(name: string, fn: () => Promise<T>): Promise<T>
  holdIfFree<T>(name: string, fn: (held: boolean) => Promise<T>): Promise<T>
}

export interface DeviceStash {
  get(key: string): string | null
  set(key: string, value: string): void
  remove(key: string): void
}

export interface PlatformErrors {
  logoutFailed(error: unknown, retry?: () => void): void
  passkeyMismatch(): Error
  report(
    error: unknown,
    context: string,
    options?: { title?: string; message?: string; retry?: { label: string; run: () => void } },
  ): void
  send(report: {
    title: string
    message: string
    context: string
    passkeyError?: unknown
  }): Promise<boolean>
  message(error: unknown): string
  words(error: unknown): string | undefined
}

export type TelemetryProps = Record<string, string | number | boolean | undefined>

export interface PlatformTelemetry {
  keyCommitted(key: { credentialId: string; pubkey: string }): void
  event(name: string, props?: TelemetryProps): void
  onboardingEvent(name: string, props?: TelemetryProps): void
  analyticsEnabled(): boolean
  paylinkEvent(event: PaylinkLifecycleEvent): void
  landing(page: string): void
  firstInTab(name: string): boolean
  firstInPage(key: string): boolean
  signingFlow(flow: string): () => void
  backupSignIn(outcome: BackupSignInOutcome, facts: BackupSignInFacts): void
}

export interface GoldenTicketProver {
  warm(): Promise<void>
  prove(inputs: Record<string, unknown>): Promise<{ proof: Uint8Array; publicInputs: string[] }>
}

export interface PlatformProvers {
  goldenTicket: GoldenTicketProver
}

export type RememberedAccount = {
  credentialId: string
  pubkeyHex: string
  l2Address: string
  usertag: string
  backup: boolean
}

export type SignInKey = {
  credentialId: string
  backup: boolean
  aaguid?: string
  usedAt?: number
}

export type SignInKeyChoice = {
  credentialId: string
  label: string
  provider?: string
  lastUsed?: true
}

export type CodedCard = {
  readonly code: ErrorCode
  readonly data?: Readonly<Record<string, string>>
}

export type WrittenCard = { readonly name: string; readonly words?: string }

export type PasskeyRefusalState = CodedCard | WrittenCard

export const cardKey = (card: PasskeyRefusalState): string =>
  "code" in card ? card.code : card.name

export type ExtensionAdvice = "use" | "install"

export type RouteRefusal = PasskeyRefusalState & RefusalExtras

export type RefusalExtras = {
  cause?: unknown
  leftover?: boolean
  extensionAdvice?: ExtensionAdvice
  chromeAdvice?: boolean
  route?: SignInRoute
  reach?: PasskeyReach
  macPhone?: boolean
  macUpdate?: boolean
}

export type WalletKey<K = unknown> = { pubkeyHex: string; record?: K }

export type StoredRecoveryMetadata = RecoveryMetadata & {
  userHandle?: string
  securityKey?: true
  backupEligible?: boolean
  nonDiscoverable?: true
}

export type AuthenticatorRecord = Pick<
  StoredRecoveryMetadata,
  | "prfAaguid"
  | "authenticatorType"
  | "securityKey"
  | "backupEligible"
  | "transports"
  | "inferredTransports"
  | "nonDiscoverable"
> & { usedAt?: number }

export interface IdentityMap<K = unknown> {
  candidates(map: string | null, rpId: string): RememberedAccount[]
  retiredCandidates(rpId: string): Promise<RememberedAccount[]>
  usertagFor(map: string | null, rpId: string, credentialId: string): string | undefined
  walletKeysFor(map: string | null, rpId: string, credentialId: string): WalletKey<K>[] | undefined
  authenticatorFor(map: string | null, pubkeyHex: string): AuthenticatorRecord | undefined
  backupRecordFor(
    map: string | null,
    credentialId: string,
  ):
    | Pick<StoredRecoveryMetadata, "backupEligible" | "securityKey" | "backup" | "passkeySet">
    | undefined
  accountBackupFor(
    map: string | null,
    rpId: string,
    l2Address: string,
  ):
    | {
        pubkeyHex: string
        credentialId: Hex
        envelope: Hex
        pointer?: Hex
        nonDiscoverable?: true
      }
    | undefined
  hasOpeningBreadcrumb(map: string | null, rpId: string): boolean
  userHandleFor(map: string | null, rpId: string, credentialId: string): string | undefined
  rememberUsertag(
    database: Database,
    rpId: string,
    credentialId: string,
    usertag: string,
  ): Promise<void>
}

export type MismatchVerdict = "wrong-key" | "not-reproduced"

export type Observation = {
  credentialId: string
  attachment?: "platform" | "cross-platform"
  recordAaguid?: string
}

export type BackupSignInOutcome = "succeeded" | "failed" | "cancelled" | "refused"

export type BackupSignInRoute = "enter" | "unlock"

export interface BackupSignInFacts {
  backupEligible?: boolean
  aaguid?: string
  route?: BackupSignInRoute
  ended?: true
}

export type RecoverResult = RecoverPasskeyResult & {
  observed?: Observation
  backup?: RecoveryMetadata["backup"]
  backupFacts?: BackupSignInFacts
  staleSet?: readonly string[]
  usertag?: string
}

export type AccountPasskeys = {
  account: Address
  l2Address?: string
  keys: readonly InstalledPasskey[]
  chosen?: string
}

export type UnsettledRecovery = RecoveredCandidates & {
  credentialId: string
  pubkeyCandidates: readonly string[]
  observed?: Observation
  userHandle?: string
  settle: (
    pubkey?: string,
    attempt?: AbortSignal,
    passkeys?: readonly string[],
  ) => Promise<RecoverResult>
  adopt: (account: AccountPasskeys) => Promise<RecoverResult>
}

export type BeginRecoveryResult = RecoverResult | UnsettledRecovery

export const isUnsettled = (result: BeginRecoveryResult): result is UnsettledRecovery =>
  "settle" in result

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

export interface SignupAuth extends AlphaAuthService {
  useLaptopCreation(creation: PasskeyCreation, choice?: PasskeyChoice): void
  rootCredentialId(l2Address?: string): Promise<string | undefined>
  createdFacts(credentialId: string): { securityKey: boolean; backupEligible?: boolean }
}

export interface AuthErrors {
  mismatchVerdict(error: unknown): MismatchVerdict | undefined
  observed(error: unknown): Pick<Observation, "attachment" | "recordAaguid"> | undefined
}

export interface L1Clients {
  walletClient: WalletClient
  account: Hex
  chain: Chain
}

export interface PlatformL1Wallet {
  clients(chainId: number, from?: Hex): Promise<L1Clients>
  isDisconnect(error: unknown): boolean
  isRejection(error: unknown): boolean
  isWrongNetwork(error: unknown): boolean
  isPromptOpen(error: unknown): boolean
}

export interface LinkOrigins {
  origin: string
  linkHost: boolean
  claimGraceSeconds?: bigint
  requestOrigin(network: Network): string
}

export type L1ExitStage = "signing" | "awaiting-browser" | "confirming"

export interface L1ExitChannel {
  target: Address
  sendTransaction: (to: Address, data: Hex) => Promise<Hex>
  waitForReceipt: (hash: Hex) => Promise<boolean>
}

export interface HelperPageChannelParams {
  destination: Address
  from?: Address
  chainId: number
  publicClient: PublicClient
  display: { title: string; lines: [string, string][] }
  onHelperOpened?: (submitUrl: string) => void
  onStage?: (stage: L1ExitStage) => void
}

export interface HelperPageTransfer {
  tx: { from?: Hex; to: Hex; data: Hex; value?: Hex; chainId: number }
  display: { title: string; lines: [string, string][] }
  onHelperOpened?: (submitUrl: string) => void
  timeoutMs?: number
  recheck?: () => Promise<void>
  beforeApprove?: (submission: string) => Promise<void>
}

export interface L1Exits {
  viaHelperPage(): boolean
  walletChannel(opts: {
    from?: Hex
    onStage?: (stage: L1ExitStage) => void
  }): Promise<L1ExitChannel>
  helperPageChannel(params: HelperPageChannelParams): L1ExitChannel
  helperPageTransfer(transfer: HelperPageTransfer): Promise<Hex>
}

export interface WalletPlatform {
  databaseBackend: DatabaseBackend
  contractStorage: IContractServiceStorage
  visible: ReadonlyStore<boolean>
  pace: Pace
  now: () => number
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
  sourceChainOpener(page: Session["page"], auth: SourceChainKeys): OpenSourceChain
  startProver(): Promise<unknown>
  errors: PlatformErrors
  telemetry: PlatformTelemetry
  provers: PlatformProvers
  links: LinkOrigins
  identityMap: IdentityMap<SignInKey>
  authErrors: AuthErrors
  l1Wallet: PlatformL1Wallet
  l1: L1Exits
  registrationAsks: ReturnType<typeof frontAskRules>
  throwawayMessenger?: () => Promise<IXmtpSender & { close(): void | Promise<void> }>
}

export interface PageIdentityConfig extends PageChainConfig {
  rpId: string
  accountServiceUrl: string
  accountServiceTestMode: boolean
}

export interface PageConfig extends PageIdentityConfig {
  contractServiceOptions: ContractServiceOptions
  liveProfilePortal: () => Promise<string>
}

export type Leaving = "no" | "leaving" | "stopping" | "stuck"

export interface Page extends PageWallet {
  platform: WalletPlatform
  database: Database
  visible: ReadonlyStore<boolean>
  pace: Pace
  query: QueryFactory
  now: () => number
  seconds: ReadonlyStore<number>
  wallClock: ReadonlyStore<number>
  leaving: Store<Leaving>
  tasks: { leave: Task }
  wake(task: Task): Promise<void>
  activeSince: Store<number>
  prover: Prover
  contractService: Service<ContractService>
  manifestGate: Service<true>
  registrationTurn: Turn
  config: PageIdentityConfig
  chain: PageChainCore
  fpcRefuelCursors: FpcRefuelCursors
  paidClaims: PaidClaims
  sponsors: PageSponsors
  oxideGenerations(
    wallet: ObsidionWallet,
    contractService: ContractService,
  ): Promise<OxideIdentityDeps>
  readAuthKeys(account: Address): Promise<BoundedAuthKeys>
  readInstalledPasskeyKey(
    masterKeys: readonly FieldLike[],
    pubkeyCandidates: readonly string[],
    deps: Omit<Parameters<typeof readInstalledPasskeyKey>[2], "reader">,
  ): Promise<InstalledKeyOutcome>
  recoveryLogs: RecoveryLogs
}

export function openPage(platform: WalletPlatform, config: PageConfig, primed?: PrimedReads): Page {
  const { pace, visible, now } = platform
  const database = openDatabase(platform.databaseBackend)
  const query = queries({ pace, visible, now })
  const chain = openPageChain(
    config,
    {
      query,
      database,
      client: () => l1PublicClient(config),
      liveProfilePortal: config.liveProfilePortal,
    },
    config.contractServiceOptions.resolveClassArtifact,
    primed,
  )
  const wallet = createPageWallet({
    contractService: contractServiceFactory({
      network: config.network,
      storage: platform.contractStorage,
      options: { ...config.contractServiceOptions, oxideTuple: () => chain.oxideTuple.read() },
    }),
  })
  const contractService = openContractService({
    wallet: wallet.wallet,
    options: config.contractServiceOptions,
  })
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
    activeSince: memoryStore(platform.startedAt),
    prover: createProver({ now }),
    ...wallet,
    contractService,
    manifestGate: manifestGate(config.network, chain.oxideTuple),
    registrationTurn: createTurn(),
    config,
    chain,
    fpcRefuelCursors: createFpcRefuelCursors({ db: database.scoped(CHAIN_READS_PREFIX) }),
    paidClaims: createPaidClaims({ db: database.scoped(PAYER_PREFIX) }),
    sponsors: pageSponsors(),
    oxideGenerations: (wallet, contractService) =>
      loadOxideGenerations(wallet, contractService, { chain }),
    readAuthKeys: (account) =>
      createOxideL1Reader(chain.l1Client()).readAuthKeysCounted(account, MAX_PASSKEY_CANDIDATES),
    readInstalledPasskeyKey: (masterKeys, pubkeyCandidates, deps) =>
      readInstalledPasskeyKey(masterKeys, pubkeyCandidates, {
        ...deps,
        reader: createOxideL1Reader(chain.l1Client()),
      }),
    recoveryLogs: recoveryLogs(query, wallet.wallet, contractService),
  }
}
