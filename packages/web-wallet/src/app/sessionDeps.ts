/** The page's one composition root for sessions: the only place they read config and singletons. */
import {
  contractServiceFactory,
  contractServiceResource,
  createOxideTeeSignerSource,
  createProvingGate,
  createTurn,
  openDatabase,
  readyValue,
  resolveAssetConstants,
  syncCatchUp,
  type Database,
  type PersistentStore,
  type ProvingGate,
  type Turn,
  createClock,
  memoryStore,
  type ReadonlyStore,
  type Store,
  type PortalCapacityRegistry,
  type Resource,
  type TeeSignerSource,
  valueOf,
} from "@obsidion/front-core"
import type { Pace } from "@obsidion/core/cadence"
import { WALLET_TOKEN_SYMBOL } from "@obsidion/core/constants"
import {
  TokenService,
  type ContractService,
  type Network,
  type Token,
  type ObsidionAccount,
  type ObsidionWallet,
} from "@obsidion/sdk"
import type { Config } from "wagmi"
import type { WebBootConfig, WebWalletConfig } from "../config/env"
import { backupPasskeySettingsEnabled } from "../config/features"
import { fleetUrl } from "../config/oxideTuple"
import { BrowserContractServiceStorage } from "../platform/contracts/BrowserContractServiceStorage"
import { getPreviousAccountWatcher } from "../features/backupPasskey/previousAccountWatcher"
import { sipaProcessingObserver } from "../features/deposit/sipaProcessingObserver"
import { registrationCustody } from "../features/registration/openRegistration"
import { createPastUser, type PastUser } from "../features/registration/pastUser"
import { createClaims, type Claims } from "../features/paylink/claims"
import { verifyTag } from "../features/contacts/registryResolution"
import { createSignupStash, type SignupStash } from "../features/registration/signupStash"
import type { OnboardingMock } from "../features/onboarding/OnboardingScreen/signupFlow"
import type { ShownAddress } from "../features/sipa/depositTarget"
import { registrationFunnel } from "../features/registration/registrationFunnel"
import { fireOnboardingEvent } from "../lib/analytics"
import { bindPasskeyEnvironment } from "../lib/passkeyTelemetry"
import { liveSavingsApy, type LiveApy } from "../features/savings/savingsGateway"
import { createWalletPrompt, type WalletPrompt } from "../session/walletPrompt"
import { pageSponsors, type PageSponsors } from "../features/registration/sponsorAccounts"
import { createPreBoot, type PreBoot } from "../session/preBoot"
import { createPreparedTicket, type PreparedTicket } from "../features/onboarding/goldenTicket"
import { pageTicketOffer, type PageTicketOffer } from "../features/paylink/ticketOffer"
import {
  rollupMigrationStores,
  type RollupMigrationStores,
} from "../features/migration/rollupMigrationStores"
import { createAuthService, walletAuth } from "../platform/auth/useAuthenticator"
import type { WebAlphaAuthService } from "../platform/auth/WebAlphaAuthService"
import {
  accountsOfSession,
  followSavedSession,
  switchSession,
  type PageSessionDeps,
  type PageSessions,
  type SessionDeps,
} from "../session/session"
import { sessionTasks } from "./sessionTasks"
import { sessionLock, type SessionLock } from "../platform/storage/activeStorage"
import { deviceState, type Device } from "../platform/storage/deviceKeys"
import { tabStash } from "../platform/storage/tabStash"
import { bindTestDatabase, opfsBackend } from "../platform/storage/walletStorage"
import { pagePace } from "../platform/pagePace"
import { createPageWallet, type PageWallet } from "../platform/wallet"
import type { ActiveTabHold } from "../ActiveTabGate/ActiveTabGate"
import { capacityRegistry } from "../features/deposit/capacityRegistry"
import type { TokenServices } from "../features/token/l2TokenService"
import { chainClocks, type ChainClock } from "../features/paylink/chainClock"
import type { ArrivalGrid } from "../features/deposit/depositArrival"
import type { SipaIntentName } from "@obsidion/core/oxide"
import type { DepositTokens } from "../features/sipa/loadDepositFacts"
import type { SpeedupEstimators } from "../features/withdraw/useFasterWithdrawal"
import type { SavingsMoveTimingLoad } from "../features/savings/savingsMoveTiming"
import type { FpcRefuel } from "../features/fees/fpcRefuel"
import { wagmiConfig } from "../session/wagmi"
import type { PageChain } from "../session/pageChain"
import {
  createPageChain,
  depositTokenReads,
  phoneReach,
  slotGrid,
  type PrimedReads,
} from "./pageChain"
import { userAgentClaims } from "../platform/userAgent"
import type { PhoneReach, UserAgentInfo } from "@obsidion/passkey-web"
import type { NoirWasm } from "../platform/noirProver"
import { pageNoirWasm } from "../platform/noirWasmStart"

const documentVisible: ReadonlyStore<boolean> = {
  get: () => document.visibilityState === "visible",
  subscribe(listener) {
    document.addEventListener("visibilitychange", listener)
    return () => document.removeEventListener("visibilitychange", listener)
  },
}

const windowFocused: ReadonlyStore<boolean> = {
  get: () => document.hasFocus(),
  subscribe(listener) {
    window.addEventListener("focus", listener)
    window.addEventListener("blur", listener)
    return () => {
      window.removeEventListener("focus", listener)
      window.removeEventListener("blur", listener)
    }
  },
}

const tokenCreator =
  (config: WebWalletConfig) =>
  async (wallet: ObsidionWallet, account: ObsidionAccount, rows: PersistentStore<Token>) => {
    const token = await TokenService.create(wallet, account)
    await seedTokenRow(config.network, token, rows)
    return token
  }

/** The wallet token's row, so the next cold boot names Main's cached balance before the token builds. */
async function seedTokenRow(network: Network, token: TokenService, rows: PersistentStore<Token>) {
  const address = token.tokenAddressOrNull?.toString()
  const entry = resolveAssetConstants(network)[WALLET_TOKEN_SYMBOL]
  if (!address || !entry) return
  const row = { address, name: entry.name, symbol: entry.symbol, decimals: entry.decimals }
  await rows.apply(address, (stored) => (stored ? undefined : row))
}

/** What the page entry builds once, after the config resolves: every session it opens shares it. */
export interface Page extends PageSessions, PageWallet {
  /** The resolved config ContractService was built from. */
  config: WebWalletConfig
  chain: PageChain
  liveProfilePortal: WebBootConfig["liveProfilePortal"]
  database: Database
  auth: WebAlphaAuthService
  visible: ReadonlyStore<boolean>
  /** Every poll on outside state waits on it; a test world wakes it. */
  pace: Pace
  /** Wall time each second, ticking while a countdown reads it. */
  seconds: ReadonlyStore<number>
  focused: ReadonlyStore<boolean>
  /** Set by a page exit that writes its sign-out first: the gates hold until the page goes. */
  leaving: Store<boolean>
  /** When this tab became the active one: the interrupted-operations sweep ends what started before. */
  activeSince: Store<number>
  /** Loaded once the wallet database opens (`ActiveTabGate`, the demo seed). */
  device: Device
  sessionLock: SessionLock
  /** This tab's signup before its passkey. */
  signup: SignupStash
  pastUser: PastUser
  claims: Claims
  /** A tag's registry binding over a fresh manifest. */
  verifyTag: (tag: string) => ReturnType<typeof verifyTag>
  teeSignerSource: TeeSignerSource
  wagmi: Config
  contractService: Resource<ContractService>
  capacity: PortalCapacityRegistry
  activeTab: ActiveTabHold
  tokenServices: TokenServices
  /** The chain seconds the page's views gate on, one clock per node. */
  chainClock: ChainClock
  /** The rollup's slot grid, once the wallet opens. */
  slotGrid: Resource<ArrivalGrid>
  userAgent: ReadonlyStore<UserAgentInfo | undefined>
  phoneReach: Resource<PhoneReach>
  /** What a SIPA of the pinned table accepts for each intent. */
  depositTokens: (intent: SipaIntentName) => Resource<DepositTokens>
  speedupEstimators: SpeedupEstimators
  savingsMoveTiming: SavingsMoveTimingLoad
  fpcRefuel: FpcRefuel
  /** Why an account's deposits wait for their sweeps; a test page has none. */
  sipaProcessingObserver?: NonNullable<SessionDeps["sipaProcessingObserver"]>
  /** A dev build's onboarding preview, read when the signup screen opens. */
  onboardingMock?: () => OnboardingMock | null
  /** A demo page's fixture deposit address, which stands in for a derived one. */
  demoDepositAddress?: (tag: string) => ShownAddress
  /** Every session of the page reads these. */
  rollup: RollupMigrationStores
  /** The one prover every session of the page shares: user flows go before background proofs. */
  proving: ProvingGate
  /** The one request a connected wallet holds for the page, whichever sheet asked. */
  walletPrompt: WalletPrompt
  /** Every registration session and tick of the page's sessions, one at a time. */
  registrationTurn: Turn
  /** Who pays each sponsored batch, over the page's auth service. */
  sponsors: PageSponsors
  /** Sky's live rate the landing advertises; the boot demands it. */
  landingRate: Resource<LiveApy>
  /** The taps the pre-boot screen took before the wallet's router was up. */
  preBoot: PreBoot
  /** The witness wasm every proof on the page waits for: started once, a failed start again. */
  noirWasm: NoirWasm
  /** A ticket signup's witness, read in the visitor's session and redeemed in the account's. */
  preparedTicket: PreparedTicket
  /** The claim server's ticket offer, which the pre-boot visitor page reads early. */
  ticketOffer: PageTicketOffer
}

/** The boot's result: the resolved config and the page built over it. */
export type PageBoot = WebBootConfig & { page: Page }

export function openPage(
  { config, contractServiceOptions, liveProfilePortal }: WebBootConfig,
  {
    primed,
    ...dev
  }: Pick<Page, "onboardingMock" | "demoDepositAddress"> & {
    primed?: PrimedReads
  } = {},
): Page {
  const database = openDatabase(opfsBackend)
  bindTestDatabase(database)
  const core = { database, device: deviceState(database), sessionLock: sessionLock() }
  bindPasskeyEnvironment(() => core.device.get().passkeyEnv)
  const auth = createAuthService(
    { ...config, backupPasskeySettings: backupPasskeySettingsEnabled },
    core,
    () => followSavedSession(core.device, sessions),
  )
  const chain = createPageChain(config, contractServiceOptions.resolveClassArtifact, primed)
  // The Main token's co-signer, built on first demand; it shares every token's fleet signers.
  let oxideSource: TeeSignerSource | undefined
  const oxideSigner = (): TeeSignerSource =>
    (oxideSource ??= createOxideTeeSignerSource({
      l1RpcUrl: config.l1RpcUrl,
      l1Chain: config.l1Chain,
      transformEnclaveUrl: (url) => fleetUrl(config, { enclaveUrl: url }),
      connect: (fleet, portal) => readyValue(chain.connectFleetSigner(fleet, portal)),
      oxideClient: () => valueOf(contractService)?.getOxideClient(),
    }))
  const wallet = createPageWallet(
    contractServiceFactory({
      network: config.network,
      storage: new BrowserContractServiceStorage(config.network),
      options: contractServiceOptions,
    }),
  )
  const contractService = contractServiceResource({
    wallet: wallet.wallet,
    options: contractServiceOptions,
    // Every sponsored rail here pays through the ClaimFPC, which each registers itself.
    registerSponsorFpc: false,
  })
  const wagmi = wagmiConfig(config)
  const noirWasm = pageNoirWasm()
  const pace = pagePace()
  const page: Page = {
    config,
    chain,
    liveProfilePortal,
    ...core,
    auth,
    visible: documentVisible,
    pace,
    seconds: createClock(1000),
    focused: windowFocused,
    leaving: memoryStore(false),
    // The gate sets it once the tab is ready; the demo and the tests keep the page start.
    activeSince: memoryStore(performance.timeOrigin),
    signup: createSignupStash(tabStash),
    pastUser: createPastUser(tabStash, wagmi, auth, config),
    claims: createClaims(),
    verifyTag: (tag) => verifyTag(page, tag),
    rollup: rollupMigrationStores(),
    proving: createProvingGate(),
    walletPrompt: createWalletPrompt(),
    registrationTurn: createTurn(),
    sponsors: pageSponsors(auth),
    landingRate: liveSavingsApy({ config, chain }),
    preBoot: createPreBoot(),
    noirWasm,
    preparedTicket: createPreparedTicket(noirWasm),
    ticketOffer: pageTicketOffer(config),
    switchTo: (namespace, handoff) => switchSession(namespace, sessions, handoff),
    teeSignerSource: {
      get label() {
        return oxideSigner().label
      },
      load: () => oxideSigner().load(),
      subscribe: (onChange) => oxideSigner().subscribe?.(onChange) ?? (() => {}),
      refresh: () => oxideSigner().refresh?.(),
    },
    wagmi,
    ...wallet,
    contractService,
    capacity: capacityRegistry(config, wallet.wallet),
    activeTab: { attempts: 0 },
    tokenServices: new WeakMap(),
    chainClock: chainClocks(pace),
    slotGrid: slotGrid(wallet.wallet),
    depositTokens: depositTokenReads({ config, chain }),
    userAgent: userAgentClaims(),
    phoneReach: phoneReach(auth),
    speedupEstimators: new WeakMap(),
    savingsMoveTiming: {},
    fpcRefuel: {},
    sipaProcessingObserver: (deposits) => sipaProcessingObserver(page, deposits),
    ...dev,
  }
  const sessions = pageSessionDeps(page)
  return page
}

export const pageSessionDeps =
  (page: Page): PageSessionDeps =>
  (namespace, handoff) => {
    return {
      namespace,
      database: page.database,
      auth: page.auth,
      device: page.device,
      sessionLock: page.sessionLock,
      leaving: page.leaving,
      wallet: page.wallet,
      contractService: page.contractService,
      visible: page.visible,
      catchUp: syncCatchUp,
      teeSignerSource: page.teeSignerSource,
      custody: registrationCustody,
      registrationCommitted: (changes) => registrationFunnel(fireOnboardingEvent)(changes),
      features: sessionTasks,
      page,
      rollup: page.rollup,
      ...(namespace.id
        ? {
            sipaProcessingObserver: page.sipaProcessingObserver,
            signIn: {
              storageId: namespace.id,
              auth: (ready: ObsidionWallet) => walletAuth(page.auth, ready, accountsOfSession),
              createToken: tokenCreator(page.config),
              handoff,
              previousAccount: getPreviousAccountWatcher(),
            },
          }
        : {}),
    }
  }
