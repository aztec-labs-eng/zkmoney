import {
  createOxideTeeSignerSource,
  ensAddresses,
  highFees,
  openPage as openEnginePage,
  pageFpcRefuel,
  pageTokenServices,
  passThroughScreener,
  PredicateScreeningService,
  screenerOf,
  screenings,
  syncCatchUp,
  type BridgeInProvider,
  type FpcRefuel,
  type HighFees,
  createClock,
  memoryStore,
  type ReadonlyStore,
  type SessionDeps,
  type Store,
  type Page as EnginePage,
  type PortalCapacityRegistry,
  type PrimedReads,
  type QueryEntry,
  type Screenings,
  type Service,
  type TeeSignerSource,
  type WithdrawalSpeedupEstimator,
  createSignupStash,
  type SignupStash,
  type TokenServices,
  type DepositTokens,
  type ArrivalGrid,
  depositCapacityRegistry,
  l1Balances,
  type L1Balances,
  readL1DepositTokenBalance,
  registrationFunnel,
  pageSpeedupEstimator,
} from "@obsidion/front-core"
import type { Pace } from "@obsidion/core/cadence"
import { createNode, Network, TokenService, type ObsidionWallet } from "@obsidion/sdk"
import { sessionTasks } from "@obsidion/wallet-features/flows/sessionTasks"
import type { Config } from "wagmi"
import { QueryClient } from "@tanstack/react-query"
import { createPublicClient, type Address, type Hex } from "viem"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import type { SipaIntentName } from "@obsidion/core/oxide"
import type { PhoneReach, UserAgentInfo } from "@obsidion/passkey-web"
import { l1Transport, type WebBootConfig, type WebWalletConfig } from "../config/env"
import { l1PublicClient } from "../config/oxideTuple"
import { registrationCustody } from "@obsidion/wallet-features/flows/registration/openRegistration"
import type { PastUser } from "@obsidion/wallet-features/registration/pastUser"
import { createPastUser } from "@obsidion/wallet-features/flows/registration/pastUserCheck"
import { createClaims, type Claims } from "@obsidion/front-core"
import { verifyTag } from "@obsidion/wallet-features/flows/contacts/registryResolution"
import type { OnboardingMock } from "@obsidion/wallet-features/flows/onboarding/signupFlow"
import { createAnalytics, type Analytics } from "../lib/analytics"
import { createDialogLayers, type DialogLayers } from "./dialogLayers"
import type { ErrorModal } from "../errors/errorModal"
import { createDemoMode, type DemoMode } from "../dev/demoFlag"
import { captureLanding } from "../lib/trafficSource"
import { sinceLoad, wallNow } from "../platform/wallClock"
import { reportBackupRotationUnreadable } from "../lib/backupPasskeyTelemetry"
import { landingRate, type LandingRate } from "@obsidion/front-core"
import { createPreBoot, type PreBoot } from "../session/preBoot"
import {
  createPreparedTicket,
  type PreparedTicket,
} from "@obsidion/wallet-features/flows/onboarding/goldenTicket"
import { pageTicketOffer, type PageTicketOffer } from "@obsidion/front-core"
import {
  rollupMigrationStores,
  type RollupMigrationStores,
} from "@obsidion/wallet-features/flows/migration/rollupMigrationStores"
import { ceremonyClock } from "../platform/auth/ceremonyClock"
import { createAuthService, walletAuth } from "../platform/auth/useAuthenticator"
import type { WebAlphaAuthService } from "../platform/auth/WebAlphaAuthService"
import { recordAddress } from "../platform/auth/WebPasskeyIdentityMap"
import { accountsOfSession, currentSession, type CurrentSession } from "../session/currentSession"
import {
  followSavedSession,
  switchSession,
  type PageSessionDeps,
  type PageSessions,
} from "../session/session"
import { browserHost, browserL1Exits, browserL1Wallet } from "./browserHost"
import { depositProcessing } from "./depositProcessing"
import { webFront } from "./sessionTasks"
import { sessionLock, type SessionLock } from "../platform/storage/activeStorage"
import { deviceState, type Device, type DeviceState } from "../platform/storage/deviceKeys"
import { SIPA_SLOTS_PREFIX, WEB_STORAGE_PREFIX } from "../platform/storage/storageKeys"
import { tabStash } from "../platform/storage/tabStash"
import type { PageTheme } from "../platform/storage/theme"
import { bindTestDatabase, opfsBackend } from "../platform/storage/walletStorage"
import { pagePace } from "../platform/pagePace"
import {
  pastUserListing,
  provePastUser,
  provePastUserForGrant,
  signPastUserMessage,
} from "../platform/pastUser/pastUserProver"
import {
  browserPlatform,
  browserProvers,
  documentVisibility,
  type BrowserPasskey,
  type BrowserPlatform,
} from "../platform/browserPlatform"
import type { TabState } from "../platform/storage/activeTab"
import { createFreshOrigin, type FreshOrigin } from "../platform/storage/freshOrigin"
import type { ActiveTabHold } from "../ActiveTabGate/ActiveTabGate"
import {
  chainClock,
  checkpointedTip,
  type ChainClock,
  type CheckpointedTip,
} from "@obsidion/front-core"
import {
  networkReadiness,
  type NetworkReady,
} from "@obsidion/wallet-features/flows/cutover/networkReadiness"
import {
  SAVINGS_ESTIMATE_TICK_MS,
  savingsMoveTimings,
  type SavingsMoveTimings,
} from "@obsidion/front-core"
import { wagmiConfig } from "../session/wagmi"
import { openL1Wallet } from "../session/l1Wallet"
import {
  createPageChain,
  createPageReads,
  depositTokenReads,
  fleetUrl,
  slotGrids,
  type PageChain,
  type PageLoaders,
  type PageReads,
} from "@obsidion/wallet-features/flows/pageChain"
import { l1ChainFor } from "@obsidion/wallet-features/flows/walletChains"
import {
  splitArrivals,
  splitReads,
  type SplitReads,
} from "@obsidion/wallet-features/flows/splits/splits"
import {
  payDetailsReads,
  type PayDetailsReads,
} from "@obsidion/wallet-features/flows/payDetails/payDetails"
import type { FoundPayDetails, FoundSplit } from "@obsidion/front-core"
import { phoneReach, userAgentClaims } from "../platform/userAgent"
import { pageNoirWasm, type NoirWasm } from "@obsidion/front-core/noir"
import type { DepositStart } from "@obsidion/wallet-features/deposit/depositStart"
import type { WithdrawStart } from "@obsidion/wallet-features/flows/withdraw/withdrawStart"
import type { PayStart } from "@obsidion/wallet-features/requests/payStart"
import type { RequestReports } from "@obsidion/wallet-features/flows/requests/requestLandingFlow"
import type { ShareReports } from "@obsidion/wallet-features/flows/splits/splitLandingFlow"
import type { ChainIdentity } from "@obsidion/core/types"
import type { ShownAddress } from "@obsidion/wallet-features/sipa/depositTarget"
import { createWalletPrompt, type WalletPrompt } from "@obsidion/front-core"
import { signInDeps } from "./signInDeps"
import { signupFront } from "./signupFront"
import type { L1Wallet } from "@obsidion/front-core"

export interface Page extends EnginePage, PageSessions, PageReads {
  config: WebWalletConfig
  chain: PageChain
  auth: WebAlphaAuthService
  device: Device
  sessionLock: SessionLock
  current: CurrentSession
  signup: SignupStash
  depositSheet: Store<boolean>
  reloadLater: Store<boolean>
  signInDeps: typeof signInDeps
  signupFront: typeof signupFront
  pastUser: PastUser
  claims: Claims
  verifyTag: (tag: string) => ReturnType<typeof verifyTag>
  teeSignerSource: TeeSignerSource
  wagmi: Config
  l1Wallet: L1Wallet
  capacity: PortalCapacityRegistry
  activeTab: ActiveTabHold
  tabState: Store<TabState>
  freshOrigin: FreshOrigin
  demo: DemoMode
  analytics: Analytics
  dialogs: DialogLayers
  endpointHolds: Store<number>
  queryClient: QueryClient
  tokenServices: TokenServices
  chainClock: ChainClock
  checkpointedTip: CheckpointedTip
  slotGrid: QueryEntry<ArrivalGrid>
  splitOf: SplitReads
  splitArrivalOf: SplitReads
  payDetailsOf: PayDetailsReads
  depositTokens: (intent: SipaIntentName) => QueryEntry<DepositTokens>
  userAgent: ReadonlyStore<UserAgentInfo | undefined>
  phoneReach: QueryEntry<PhoneReach>
  networkReady: NetworkReady
  highFees: HighFees
  l1Balance: L1Balances
  screening: Screenings
  notificationsOpen: Store<boolean>
  ensAddress: ReturnType<typeof ensAddresses>
  speedupEstimator: Service<WithdrawalSpeedupEstimator>
  savingsMoveTiming: SavingsMoveTimings
  savingsEstimateClock: ReadonlyStore<number>
  fpcRefuel: Service<FpcRefuel>
  sipaProcessingObserver?: NonNullable<SessionDeps["sipaProcessingObserver"]>
  onboardingMock?: () => OnboardingMock<BrowserPasskey> | null
  demoDepositAddress?: (tag: string) => ShownAddress
  screens?: PageScreens
  rollup: RollupMigrationStores
  walletPrompt: WalletPrompt
  landingRate: LandingRate
  preBoot: PreBoot
  noirWasm: NoirWasm
  preparedTicket: PreparedTicket
  ticketOffer: PageTicketOffer
  theme: PageTheme
  platform: BrowserPlatform
}

export interface PageScreens {
  deposit?: DepositStart
  withdraw?: WithdrawStart
  pay?: PayStart
  payReports?: RequestReports
  split?: { seed: Hex; account?: true; reports: ShareReports; chainIdentity: ChainIdentity }
}

export type PageBoot = WebBootConfig & { page: Page }

export function openPage(
  { config, contractServiceOptions, liveProfilePortal }: WebBootConfig,
  {
    primed,
    pace = pagePace(),
    visible = documentVisibility(),
    freshOrigin = createFreshOrigin(),
    demo = createDemoMode(),
    analytics = createAnalytics(captureLanding(wallNow()), demo),
    dialogs = createDialogLayers(),
    errors,
    l1Wallet: devL1Wallet,
    teeSignerSource: devTeeSigner,
    bridgeInProvider,
    loaders,
    chainClock: demoChainClock,
    now: demoNow,
    ...dev
  }: Pick<Page, "onboardingMock" | "demoDepositAddress" | "screens"> & {
    primed?: PrimedReads
    pace?: Pace
    visible?: ReadonlyStore<boolean>
    freshOrigin?: FreshOrigin
    demo?: DemoMode
    analytics?: Analytics
    dialogs?: DialogLayers
    errors: ErrorModal
    bridgeInProvider?: BridgeInProvider
    loaders?: Partial<PageLoaders>
    l1Wallet?: (page: Pick<Page, "pace" | "wagmi">) => L1Wallet
    teeSignerSource?: TeeSignerSource
    now?: () => number
    chainClock?: ChainClock
  },
): Page {
  const wagmi = wagmiConfig(config, demo)
  const noirWasm = pageNoirWasm()
  const current = currentSession()
  const host = browserHost(current, analytics, errors.report)
  const platform = {
    ...browserPlatform(config, pace, visible, {
      ...host,
      provers: browserProvers(noirWasm, host.telemetry, () => engine),
      l1Wallet: browserL1Wallet(wagmi),
      l1: browserL1Exits(config, wagmi, pace, () => engine),
    }),
    ...(demoNow && { now: demoNow }),
    ...(demo.active() && { databaseBackend: { ...opfsBackend, durable: () => true } }),
  }
  const engine = openEnginePage(
    platform,
    { ...config, contractServiceOptions, liveProfilePortal },
    primed,
  )
  const { database, prover, query, now, contractService } = engine
  bindTestDatabase(database)
  const core = {
    database,
    device: deviceState(database),
    sessionLock: sessionLock(),
    current,
  }
  analytics.passkeys.bindEnvironment(() => core.device.get().passkeyEnv)
  analytics.passkeys.bindClock(ceremonyClock({ now, seconds: engine.seconds }))
  const auth = createAuthService(
    config,
    {
      ...core,
      signing: prover.signing,
      analytics,
      now,
      seconds: engine.seconds,
      passkeyRequest: dialogs.passkeyRequest,
    },
    () => followSavedSession(core.device, sessions),
  )
  const chain = createPageChain(
    config,
    { query, now },
    loaders?.resolveTag ? { ...engine.chain, resolveTag: loaders.resolveTag } : engine.chain,
  )
  const teeSignerSource =
    devTeeSigner ??
    createOxideTeeSignerSource({
      l1RpcUrl: config.l1RpcUrl,
      l1Chain: config.l1Chain,
      transformEnclaveUrl: (url) => fleetUrl(config, { enclaveUrl: url }),
      connect: (fleet, portal) => chain.connectFleetSigner(fleet, portal).ready(),
      tuple: chain.oxideTuple,
      outOfDate: chain.outOfDate,
    })
  const tabState = memoryStore<TabState>("pending")
  const { wallet } = engine
  const speedupEstimator = pageSpeedupEstimator(wallet, config, now)
  let node: AztecNode | undefined
  const pageNode = () => (node ??= createNode(config.nodeUrl, config.nodeApiKey))
  const claims = createClaims()
  const screening = screenings(
    query,
    loaders?.screening
      ? { screen: loaders.screening }
      : config.predicate
      ? new PredicateScreeningService(config.predicate)
      : passThroughScreener,
  )
  const page: Page = {
    ...engine,
    config,
    chain,
    ...core,
    auth,
    signup: createSignupStash(tabStash),
    depositSheet: memoryStore(false),
    reloadLater: memoryStore(false),
    signInDeps,
    signupFront,
    pastUser: createPastUser(
      tabStash,
      (account) => signPastUserMessage(wagmi, account),
      {
        prove: (req) => pastUserListing(provePastUser(config, req)),
        proveForGrant: (signature) => pastUserListing(provePastUserForGrant(config, signature)),
      },
      auth,
      config,
      now,
      platform.l1Wallet,
      claims,
      screenerOf(screening),
      host.telemetry,
    ),
    claims,
    verifyTag: (tag) => verifyTag(page, tag),
    rollup: rollupMigrationStores(platform.storage.account),
    walletPrompt: createWalletPrompt(),
    landingRate: landingRate(query, { config, chain }),
    preBoot: createPreBoot(location.search),
    noirWasm,
    preparedTicket: createPreparedTicket(platform.provers.goldenTicket),
    ticketOffer: pageTicketOffer(query, config.accountServiceUrl),
    theme: platform.theme,
    platform,
    switchTo: (namespace, handoff) => switchSession(namespace, sessions, handoff),
    teeSignerSource,
    wagmi,
    l1Wallet: devL1Wallet?.({ pace, wagmi }) ?? openL1Wallet({ wagmi, report: errors.report }),
    capacity: depositCapacityRegistry(
      {
        l1Client: () => l1PublicClient(config),
        preBootNode: () => createNode(config.nodeUrl, config.nodeApiKey),
        sandbox: config.network === Network.SANDBOX,
        now,
      },
      wallet,
      query,
    ),
    activeTab: { attempts: 0 },
    tabState,
    freshOrigin,
    demo,
    analytics,
    dialogs,
    endpointHolds: memoryStore(0),
    queryClient: new QueryClient(),
    tokenServices: pageTokenServices(wallet),
    chainClock: demoChainClock ?? chainClock(query, wallet, now),
    checkpointedTip: checkpointedTip(query, wallet),
    slotGrid: loaders?.slotGrid
      ? query<[], ArrivalGrid>("slotGrid", { load: loaders.slotGrid })()
      : slotGrids(query, pageNode),
    splitOf: loaders?.split
      ? query<[string], FoundSplit | null>("split", { load: loaders.split })
      : splitReads(query, pageNode),
    splitArrivalOf: loaders?.split
      ? query<[string], FoundSplit | null>("splitArrival", { load: loaders.split })
      : splitArrivals(query, pageNode),
    payDetailsOf: loaders?.payDetails
      ? query<[string], FoundPayDetails | null>("payDetails", { load: loaders.payDetails })
      : payDetailsReads(query, pageNode),
    depositTokens: depositTokenReads(query, { config, chain }),
    userAgent: userAgentClaims(query),
    phoneReach: phoneReach(query, auth),
    networkReady: networkReadiness(query, wallet),
    highFees: highFees(
      query,
      { network: config.network, publicClient: () => l1PublicClient(config) },
      wallet,
      contractService,
    ),
    l1Balance: l1Balances(query, (account, token) =>
      readL1DepositTokenBalance(account, token, { config, chain }),
    ),
    screening,
    ensAddress: loaders?.ensAddress
      ? query<[name: string], Address | null>("ensAddress", { load: loaders.ensAddress, stale: 0 })
      : ensAddresses(query, () => chain.ensClient()),
    notificationsOpen: memoryStore(false),
    speedupEstimator,
    savingsMoveTiming: savingsMoveTimings(query, { wallet, speedupEstimator }),
    savingsEstimateClock: createClock(SAVINGS_ESTIMATE_TICK_MS, now, engine.visible),
    fpcRefuel: pageFpcRefuel(
      wallet,
      {
        publicClient: () =>
          createPublicClient({
            chain: l1ChainFor(config.l1ChainId),
            transport: l1Transport(config),
          }),
        threshold: config.fpcRefuelThreshold,
      },
      chain,
    ),
    sipaProcessingObserver: (deposits) => depositProcessing(page, deposits),
    ...createPageReads({ config, chain }, query, {
      bridgeOut: chain.bridgeOut,
      bridgeInProvider,
      loaders,
      now,
    }),
    ...dev,
  }
  const sessions = pageSessionDeps(page)
  return page
}

export const pageSessionDeps = (page: Page): PageSessionDeps => ({
  current: page.current,
  open: (namespace, handoff) => {
    return {
      namespace,
      database: page.database,
      leaving: page.leaving,
      wallet: page.wallet,
      contractService: page.contractService,
      visible: page.visible,
      catchUp: syncCatchUp,
      teeSignerSource: page.teeSignerSource,
      sinceLoad,
      storagePrefixes: { root: WEB_STORAGE_PREFIX, sipaSlots: SIPA_SLOTS_PREFIX },
      openedAddress: () => {
        const { storageId, passkeyMap, credentialId } = page.device.get()
        if (namespace.id === null || storageId !== namespace.id || !credentialId) return undefined
        return recordAddress(passkeyMap, page.config.rpId, credentialId)
      },
      custody: registrationCustody,
      registrationCommitted: (changes) =>
        registrationFunnel(page.analytics.fireOnboardingEvent)(changes),
      features: sessionTasks(page, webFront(page)),
      page,
      rollup: page.rollup,
      ...(namespace.id
        ? {
            sipaProcessingObserver: page.sipaProcessingObserver,
            signIn: {
              storageId: namespace.id,
              auth: (ready: ObsidionWallet) =>
                walletAuth(page.auth, ready, () => accountsOfSession(page.current)),
              createToken: (wallet, account) => TokenService.create(wallet, account),
              handoff,
              backupRotationUnreadable: (row) =>
                reportBackupRotationUnreadable(page.analytics, row),
            },
          }
        : {}),
    }
  },
})

declare module "@obsidion/front-core" {
  interface SessionParts {
    page: Page
    auth: WebAlphaAuthService
    device: ReadonlyStore<DeviceState>
    sessionLock: SessionLock
    claims: Claims
  }
}
