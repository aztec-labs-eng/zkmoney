import { createPace } from "@obsidion/core/cadence"
import { BrowserPasskeyCeremony, DEFAULT_CEREMONY_TIMING } from "@obsidion/passkey-web"
import { ceremonyClock } from "../../src/platform/auth/ceremonyClock"
import { createElement } from "react"
import type { Root } from "react-dom/client"
import { http } from "viem"
import { foundry } from "viem/chains"
import { createConfig } from "wagmi"
import { QueryClient } from "@tanstack/react-query"
import {
  createFpcRefuelCursors,
  createPaidClaims,
  createPageWallet,
  createProver,
  createTurn,
  createClock,
  ensAddresses,
  escrowReads,
  memoryStore,
  openDatabase,
  pageSponsors,
  loadOxideGenerations,
  createOxideL1Reader,
  MAX_PASSKEY_CANDIDATES,
  readInstalledPasskeyKey,
  highFees,
  pageTokenServices,
  passThroughScreener,
  queries,
  screenerOf,
  screenings,
  service,
  type AddressScreener,
  type Database,
  type Leaving,
  type PrimedReads,
  createSignupStash,
  depositCapacityRegistry,
  l1Balances,
  openPageTasks,
  stopPageWallet,
} from "@obsidion/front-core"
import { createNode, Network } from "@obsidion/sdk"
import { browserHost, browserL1Exits, browserL1Wallet } from "../../src/app/browserHost"
import {
  browserAuthErrors,
  browserIdentityMap,
  browserProvers,
} from "../../src/platform/browserPlatform"
import type { Page } from "../../src/app/sessionDeps"
import { signInDeps } from "../../src/app/signInDeps"
import { signupFront } from "../../src/app/signupFront"
import {
  closeSession,
  currentSession,
  CurrentSessionContext,
  type CurrentSession,
} from "../../src/session/currentSession"
import { isWalletRejection, openL1Wallet } from "../../src/session/l1Wallet"
import { createPreBoot } from "../../src/session/preBoot"
import { createPreparedTicket } from "@obsidion/wallet-features/flows/onboarding/goldenTicket"
import { pageTicketOffer } from "@obsidion/front-core"
import {
  createPageReads,
  depositTokenReads,
  slotGrids,
} from "@obsidion/wallet-features/flows/pageChain"
import { phoneReach, userAgentClaims } from "../../src/platform/userAgent"
import { pageTheme } from "../../src/platform/storage/theme"
import {
  browserSourceChainOpener,
  sourceGenerations,
  startBrowserProver,
} from "../../src/platform/browserPlatform"
import type { WebWalletConfig } from "../../src/config/env"
import {
  WebAlphaAuthService,
  type WebAlphaAuthServiceOptions,
} from "../../src/platform/auth/WebAlphaAuthService"
import { createPastUser } from "@obsidion/wallet-features/flows/registration/pastUserCheck"
import {
  pastUserListing,
  provePastUser,
  provePastUserForGrant,
  signPastUserMessage,
} from "../../src/platform/pastUser/pastUserProver"
import { createClaims } from "@obsidion/front-core"
import { verifyTag } from "@obsidion/wallet-features/flows/contacts/registryResolution"
import { sessionLock, type SessionLock } from "../../src/platform/storage/activeStorage"
import { tabStash } from "../../src/platform/storage/tabStash"
import { TEST_CONFIG } from "./seedBootConfig"
import { testPageChain } from "./pageChain"
import { recoveryLogsHolding } from "./recoveryLogs"
import { deviceState, writeDeviceKeys, type Device } from "../../src/platform/storage/deviceKeys"
import { opfsBackend } from "../../src/platform/storage/walletStorage"
import { rollupMigrationStores } from "@obsidion/wallet-features/flows/migration/rollupMigrationStores"
import { webStorage } from "../../src/platform/storage/WebStorageAdapter"
import { pageNoirWasm } from "@obsidion/front-core/noir"
import { chainClock, checkpointedTip } from "@obsidion/front-core"
import { SAVINGS_ESTIMATE_TICK_MS } from "@obsidion/front-core"
import { networkReadiness } from "@obsidion/wallet-features/flows/cutover/networkReadiness"
import { l1PublicClient } from "../../src/config/oxideTuple"
import { createWalletPrompt } from "@obsidion/front-core"
import type { TabState } from "../../src/platform/storage/activeTab"
import { createFreshOrigin } from "../../src/platform/storage/freshOrigin"
import { testDialogs, uiRoot } from "./uiRoot"
import { testAnalytics } from "./analytics"
import { testErrors } from "./errors"
import { testDemo } from "./demo"
import type { Analytics } from "../../src/lib/analytics"
import { installNodeWebStorage } from "./nodeWebStorage"

installNodeWebStorage()

/** Screening verdicts over `screener`, for a suite that renders under a `ScreeningProvider`. */
export const testScreenings = (screener: AddressScreener = passThroughScreener) =>
  screenings(
    queries({ pace: createPace(), visible: memoryStore(true).readonly, now: () => Date.now() }),
    screener,
  )

/** A service a suite's page never builds. */
const never = (name: string) =>
  service(name, { from: [], retry: "manual" }, () => new Promise<never>(() => {}))

type Core = {
  database: Database
  device: Device
  sessionLock: SessionLock
  current: CurrentSession
  analytics: Analytics
  now: () => number
}

/** `test/setup.ts` reloads its device keys before each test. */
const TEST_PAGE = Symbol.for("zk.money/test-page")

/** A suite that never opens the wallet store loads no device keys. */
const unopened = () => undefined

/**
 * The suite's page database, device keys, session lock and current session, built on first use.
 * The device keys load at once, ahead of every write made through the database.
 */
export function testCore(): Core {
  const holder = globalThis as { [TEST_PAGE]?: Core }
  if (!holder[TEST_PAGE]) {
    const database = openDatabase(opfsBackend)
    const device = deviceState(database)
    void device.load().then(undefined, unopened)
    holder[TEST_PAGE] = {
      database,
      device,
      sessionLock: sessionLock(),
      current: currentSession(),
      analytics: testAnalytics(),
      now: () => Date.now(),
    }
  }
  return holder[TEST_PAGE]
}

/** The page core over `database`: the suite's own, or one with its own device keys. */
export function pageOver(database: Database): Core {
  const core = testCore()
  if (database === core.database) return core
  const device = deviceState(database)
  void device.load().then(undefined, unopened)
  return { ...core, database, device }
}

/** The suite page's open session, if any. */
export const openedTestSession = () => testCore().current.open.get()

/** Closes the suite page's session; the page still serves the account it served. */
export const closeTestSession = () => closeSession(testCore().current)

/**
 * Closes the suite page's session and forgets the account it served, for a suite whose tests each
 * import the wallet's modules afresh as a new page.
 */
export function leaveTestPage(): void {
  closeTestSession()
  testCore().current.served = undefined
}

/** A root whose trees render under the suite page's session, as the wallet entry's do. */
export const pageRoot = (container: Element | DocumentFragment): Root =>
  uiRoot(container, (children) =>
    createElement(CurrentSessionContext.Provider, { value: testCore().current }, children),
  )

/** The suite page's device keys as saved. */
export const committed = () => testCore().device.get()

/** An auth service over this test's page, `options` in place of its defaults. */
export const testAuth = (options: Partial<WebAlphaAuthServiceOptions> = {}) =>
  new WebAlphaAuthService({
    ...testCore(),
    rpId: "localhost",
    ceremony: testCeremony(),
    ...options,
  })

/**
 * The browser's ceremony on a clock like the page's, reporting to the suite's dialog layers, as the
 * page's auth service builds one.
 */
export const testCeremony = () =>
  new BrowserPasskeyCeremony(
    ceremonyClock(testClock),
    DEFAULT_CEREMONY_TIMING,
    undefined,
    testDialogs().passkeyRequest,
  )

/** No connectors: a suite connects no L1 wallet. */
export const testWagmi = createConfig({
  chains: [foundry],
  connectors: [],
  multiInjectedProviderDiscovery: false,
  transports: { [foundry.id]: http() },
  storage: null,
})

/** The sandbox config `test/setup.ts` resolves for each suite. */
export const defaultConfig = (globalThis as { [TEST_CONFIG]?: WebWalletConfig })[TEST_CONFIG]!

/**
 * A page's input, built on its first read: a suite that stubs a module or global it names and
 * never reaches its domain never builds it.
 */
function lazy<T extends object>(build: () => T): T {
  let built: T | undefined
  return new Proxy({} as T, {
    get: (_, key) => (built ??= build())[key as keyof T],
  })
}

/** The browser's reporting and its reading of wallet and helper page failures, for a flow under test. */
export const testPlatform = () => ({
  ...browserHost(testCore().current, testCore().analytics, testErrors().report),
  identityMap: browserIdentityMap,
  authErrors: browserAuthErrors,
  now: () => Date.now(),
  l1Wallet: browserL1Wallet(testWagmi),
  l1: browserL1Exits(defaultConfig, testWagmi, createPace(), () => testClock),
})

/** A page's clock over the test's timers. */
const testClock = { now: () => Date.now(), seconds: createClock(1000, () => Date.now()) }

/**
 * A visible page over the test's wallet database, with `auth` and `config` in place of its own, its
 * reads `primed`.
 */
export function testPage(
  auth?: unknown,
  config: WebWalletConfig = defaultConfig,
  primed?: PrimedReads,
): Page {
  const pageAuth = (auth as WebAlphaAuthService) ?? testAuth()
  // Read on a proof's first call: a suite that mocks the prover names no init.
  const noirWasm = pageNoirWasm()
  const telemetry = browserHost(
    testCore().current,
    testCore().analytics,
    testErrors().report,
  ).telemetry
  const provers = browserProvers(noirWasm, telemetry, () => page)
  // Suites run as the active tab; takeover suites revoke it.
  const tabState = memoryStore<TabState>("active")
  const wallet = createPageWallet({ contractService: {} as never })
  const contractService = never("contractService")
  const pace = createPace()
  const visible = memoryStore(true).readonly
  const now = () => Date.now()
  const query = queries({ pace, visible, now })
  const screening = screenings(query, passThroughScreener)
  const theme = pageTheme({ dataset: {} })
  const chain = testPageChain(config, { query, database: testCore().database, now }, primed)
  const leaving = memoryStore<Leaving>("no")
  const claims = createClaims()
  const page: Page = {
    ...testCore(),
    config,
    chain,
    demo: testDemo(),
    dialogs: testDialogs(),
    ...createPageReads({ config, chain }, query, { bridgeOut: chain.bridgeOut, now }),
    auth: pageAuth,
    visible,
    pace,
    query,
    // The test page holds no PXE: a claim reads the escrow through its own service.
    escrowRead: escrowReads(query, () =>
      Promise.reject(new Error("the test page reads no escrow")),
    ),
    now,
    seconds: createClock(1000, now),
    wallClock: createClock(30_000, now),
    leaving,
    ...openPageTasks({
      database: testCore().database,
      leaving,
      stopPxe: () => stopPageWallet(wallet),
      platform: lazy(() => page.platform),
      visible,
      pace,
      now,
    }),
    activeSince: memoryStore(performance.timeOrigin),
    signup: createSignupStash(tabStash),
    depositSheet: memoryStore(false),
    reloadLater: memoryStore(false),
    signInDeps,
    signupFront,
    pastUser: createPastUser(
      tabStash,
      (account) => signPastUserMessage(testWagmi, account),
      {
        prove: (req) => pastUserListing(provePastUser(config, req)),
        proveForGrant: (signature) => pastUserListing(provePastUserForGrant(config, signature)),
      },
      pageAuth,
      config,
      now,
      { isRejection: isWalletRejection },
      claims,
      screenerOf(screening),
      telemetry,
    ),
    claims,
    verifyTag: (tag) => verifyTag(page, tag),
    rollup: rollupMigrationStores(webStorage),
    prover: createProver({ now: () => Date.now() }),
    walletPrompt: createWalletPrompt(),
    registrationTurn: createTurn(),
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
    recoveryLogs: recoveryLogsHolding(),
    landingRate: query<[], { rate: undefined }>("landingRate", {
      load: async () => ({ rate: undefined }),
    })(),
    preBoot: createPreBoot(),
    noirWasm,
    preparedTicket: createPreparedTicket(provers.goldenTicket),
    ticketOffer: pageTicketOffer(query, config.accountServiceUrl),
    theme,
    platform: lazy(() => ({
      ...browserHost(testCore().current, testCore().analytics, testErrors().report),
      l1Wallet: browserL1Wallet(testWagmi),
      identityMap: browserIdentityMap,
      authErrors: browserAuthErrors,
      provers,
      l1: browserL1Exits(config, testWagmi, pace, () => page),
      generations: sourceGenerations,
      sourceChainOpener: browserSourceChainOpener,
      startProver: startBrowserProver,
      databaseBackend: opfsBackend,
      contractStorage: {} as never,
      visible,
      pace,
      now,
      startedAt: performance.timeOrigin,
      theme,
    })),
    switchTo: () => {
      throw new Error("testPage switches no session")
    },
    // A suite's page reaches no fleet signer: a connect waits until the service drops it.
    teeSignerSource: {
      label: "test",
      load: (signal) =>
        new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason))),
    },
    wagmi: testWagmi,
    l1Wallet: openL1Wallet({ wagmi: testWagmi, report: testErrors().report }),
    ...wallet,
    contractService,
    manifestGate: never("manifestGate"),
    capacity: depositCapacityRegistry(
      {
        l1Client: () => l1PublicClient(config),
        preBootNode: () => createNode(config.nodeUrl, config.nodeApiKey),
        sandbox: config.network === Network.SANDBOX,
        now,
      },
      wallet.wallet,
      query,
    ),
    activeTab: { attempts: 0 },
    tabState,
    freshOrigin: createFreshOrigin(),
    endpointHolds: memoryStore(0),
    queryClient: new QueryClient(),
    tokenServices: pageTokenServices(wallet.wallet),
    chainClock: chainClock(query, wallet.wallet, now),
    checkpointedTip: checkpointedTip(query, wallet.wallet),
    // A suite's page reads no slot grid.
    slotGrid: slotGrids(query, () => ({ getL1Constants: () => new Promise<never>(() => {}) })),
    depositTokens: depositTokenReads(query, { config, chain }),
    userAgent: userAgentClaims(query),
    phoneReach: phoneReach(query, pageAuth),
    networkReady: networkReadiness(query, wallet.wallet),
    highFees: highFees(
      query,
      { network: config.network, publicClient: () => l1PublicClient(config) },
      wallet.wallet,
      contractService,
    ),
    // A suite's page reads no L1 balance.
    l1Balance: l1Balances(query, () => new Promise<never>(() => {})),
    screening,
    ensAddress: ensAddresses(query, () => page.chain.ensClient()),
    notificationsOpen: memoryStore(false),
    speedupEstimator: never("speedupEstimator"),
    savingsMoveTiming: query<[], never>("savingsMoveTiming", { load: () => new Promise(() => {}) }),
    splitOf: query<[string], never>("split", { load: () => new Promise(() => {}) }),
    splitArrivalOf: query<[string], never>("splitArrival", { load: () => new Promise(() => {}) }),
    payDetailsOf: query<[string], never>("payDetails", { load: () => new Promise(() => {}) }),
    savingsEstimateClock: createClock(SAVINGS_ESTIMATE_TICK_MS, now, visible),
    fpcRefuel: never("fpcRefuel"),
    fpcRefuelCursors: createFpcRefuelCursors({ db: testCore().database }),
    paidClaims: createPaidClaims({ db: testCore().database }),
  }
  return page
}

/** Saves device keys through the page's database. */
export const seedDeviceKeys = (values: Parameters<typeof writeDeviceKeys>[1]) =>
  writeDeviceKeys(testCore().database, values)

/** Reads the device keys again, for a test that reopened the wallet store under the page. */
export const reloadDevice = () => testCore().device.load()
