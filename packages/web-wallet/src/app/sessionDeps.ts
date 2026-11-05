/** The page's one composition root for sessions: the only place they read config and singletons. */
import {
  contractServiceResource,
  createOxideTeeSignerSource,
  createProvingGate,
  createTurn,
  openDatabase,
  resolveAssetConstants,
  syncCatchUp,
  type Database,
  type PersistentStore,
  type ProvingGate,
  type Turn,
  memoryStore,
  type ReadonlyStore,
  type Store,
  type Resource,
  type TeeSignerSource,
} from "@obsidion/front-core"
import type { Pace } from "@obsidion/core/cadence"
import { WALLET_TOKEN_SYMBOL } from "@obsidion/core/constants"
import {
  TokenService,
  type ContractService,
  type Token,
  type ObsidionAccount,
  type ObsidionWallet,
} from "@obsidion/sdk"
import type { Config } from "wagmi"
import {
  getConfig,
  getContractServiceOptions,
  type WebBootConfig,
  type WebWalletConfig,
} from "../config/env"
import { backupPasskeySettingsEnabled } from "../config/features"
import { fleetUrl } from "../config/oxideTuple"
import { connectFleetSigner } from "../features/token/oxideToken"
import { BrowserContractServiceStorage } from "../platform/contracts/BrowserContractServiceStorage"
import { getPreviousAccountWatcher } from "../features/backupPasskey/previousAccountWatcher"
import { sipaProcessingObserver } from "../features/deposit/sipaProcessingObserver"
import { registrationCustody } from "../features/registration/openRegistration"
import { createPastUser, type PastUser } from "../features/registration/pastUser"
import { createClaims, type Claims } from "../features/paylink/claims"
import { createSignupStash, type SignupStash } from "../features/registration/signupStash"
import type { OnboardingMock } from "../features/onboarding/OnboardingScreen/signupFlow"
import type { ShownAddress } from "../features/sipa/depositTarget"
import { registrationFunnel } from "../features/registration/registrationFunnel"
import { fireOnboardingEvent } from "../lib/analytics"
import { bindPasskeyEnvironment } from "../lib/passkeyTelemetry"
import { withdrawalRails } from "../features/withdraw/withdrawGateway"
import { createWalletPrompt, type WalletPrompt } from "../session/walletPrompt"
import { pageSponsors, type PageSponsors } from "../features/registration/sponsorAccounts"
import { createPreBoot, type PreBoot } from "../session/preBoot"
import { createPreparedTicket, type PreparedTicket } from "../features/onboarding/goldenTicket"
import {
  rollupMigrationStores,
  type RollupMigrationStores,
} from "../features/migration/rollupMigrationStores"
import { activeTabSince } from "../platform/activeTabSince"
import { createAuthService, walletAuth } from "../platform/auth/useAuthenticator"
import type { WebAlphaAuthService } from "../platform/auth/WebAlphaAuthService"
import {
  accountsOfSession,
  followSavedSession,
  switchSession,
  type PageSessionDeps,
  type PageSessions,
} from "../session/session"
import { sessionTasks } from "./sessionTasks"
import { sessionLock, type SessionLock } from "../platform/storage/activeStorage"
import { deviceState, type Device } from "../platform/storage/deviceKeys"
import { tabStash } from "../platform/storage/tabStash"
import { bindTestDatabase, opfsBackend } from "../platform/storage/walletStorage"
import { pagePace } from "../platform/pagePace"
import { pageWallet } from "../platform/wallet"
import { wagmiConfig } from "../session/wagmi"
import type { PageChain } from "../session/pageChain"
import { createPageChain } from "./pageChain"

const documentVisible: ReadonlyStore<boolean> = {
  get: () => document.visibilityState === "visible",
  subscribe(listener) {
    document.addEventListener("visibilitychange", listener)
    return () => document.removeEventListener("visibilitychange", listener)
  },
}

async function createToken(
  wallet: ObsidionWallet,
  account: ObsidionAccount,
  rows: PersistentStore<Token>,
) {
  const token = await TokenService.create(wallet, account)
  await seedTokenRow(token, rows)
  return token
}

/** The wallet token's row, so the next cold boot names Main's cached balance before the token builds. */
async function seedTokenRow(token: TokenService, rows: PersistentStore<Token>) {
  const address = token.tokenAddressOrNull?.toString()
  // eslint-disable-next-line local/page-singleton -- ZKM-1778
  const entry = resolveAssetConstants(getConfig().network)[WALLET_TOKEN_SYMBOL]
  if (!address || !entry) return
  const row = { address, name: entry.name, symbol: entry.symbol, decimals: entry.decimals }
  await rows.apply(address, (stored) => (stored ? undefined : row))
}

/** What the page entry builds once, after the config resolves: every session it opens shares it. */
export interface Page extends PageSessions {
  /** The resolved config ContractService was built from. */
  config: WebWalletConfig
  chain: PageChain
  database: Database
  auth: WebAlphaAuthService
  visible: ReadonlyStore<boolean>
  /** Every poll on outside state waits on it; a test world wakes it. */
  pace: Pace
  /** Set by a page exit that writes its sign-out first: the gates hold until the page goes. */
  leaving: Store<boolean>
  /** Loaded once the wallet database opens (`ActiveTabGate`, the demo seed). */
  device: Device
  sessionLock: SessionLock
  /** This tab's signup before its passkey. */
  signup: SignupStash
  pastUser: PastUser
  claims: Claims
  teeSignerSource: TeeSignerSource
  wagmi: Config
  contractService(wallet: Resource<ObsidionWallet>): Resource<ContractService>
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
  /** The taps the pre-boot screen took before the wallet's router was up. */
  preBoot: PreBoot
  /** A ticket signup's witness, read in the visitor's session and redeemed in the account's. */
  preparedTicket: PreparedTicket
}

/** The boot's result: the resolved config and the page built over it. */
export type PageBoot = WebBootConfig & { page: Page }

export function openPage(
  config: WebWalletConfig,
  dev: Pick<Page, "onboardingMock" | "demoDepositAddress"> = {},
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
  // The Main token's co-signer, built on first demand; it shares every token's fleet signers.
  let oxideSource: TeeSignerSource | undefined
  const oxideSigner = (): TeeSignerSource => {
    // eslint-disable-next-line local/page-singleton -- ZKM-1778
    const config = getConfig()
    return (oxideSource ??= createOxideTeeSignerSource({
      l1RpcUrl: config.l1RpcUrl,
      l1Chain: config.l1Chain,
      transformEnclaveUrl: (url) => fleetUrl(config, { enclaveUrl: url }),
      connect: connectFleetSigner,
    }))
  }
  // Keyed by wallet: the page's wallet starts as a stand-in until the active tab boots one.
  const contractServices = new WeakMap<Resource<ObsidionWallet>, Resource<ContractService>>()
  const wagmi = wagmiConfig(config)
  const page: Page = {
    // ZKM-1778
    config,
    chain: createPageChain(config),
    ...core,
    auth,
    visible: documentVisible,
    pace: pagePace(),
    leaving: memoryStore(false),
    signup: createSignupStash(tabStash),
    pastUser: createPastUser(tabStash, wagmi, auth),
    claims: createClaims(),
    rollup: rollupMigrationStores(),
    proving: createProvingGate(),
    walletPrompt: createWalletPrompt(),
    registrationTurn: createTurn(),
    sponsors: pageSponsors(auth),
    preBoot: createPreBoot(),
    preparedTicket: createPreparedTicket(),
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
    contractService(wallet) {
      let service = contractServices.get(wallet)
      if (!service) {
        service = contractServiceResource({
          wallet,
          get network() {
            // eslint-disable-next-line local/page-singleton -- ZKM-1778
            return getConfig().network
          },
          get storage() {
            // eslint-disable-next-line local/page-singleton -- ZKM-1778
            return new BrowserContractServiceStorage(getConfig().network)
          },
          get options() {
            // eslint-disable-next-line local/page-singleton -- ZKM-1778
            return getContractServiceOptions()
          },
          // Every sponsored rail here pays through the ClaimFPC, which each registers itself.
          registerSponsorFpc: false,
        })
        contractServices.set(wallet, service)
      }
      return service
    },
    ...dev,
  }
  const sessions = pageSessionDeps(page)
  return page
}

export const pageSessionDeps =
  (page: Page): PageSessionDeps =>
  (namespace, handoff) => {
    // eslint-disable-next-line local/page-singleton -- ZKM-1778
    const wallet = pageWallet()
    return {
      // ZKM-1778
      config: page.config,
      chain: page.chain,
      namespace,
      database: page.database,
      auth: page.auth,
      device: page.device,
      sessionLock: page.sessionLock,
      leaving: page.leaving,
      wallet,
      contractService: page.contractService(wallet),
      visible: page.visible,
      pace: page.pace,
      get network() {
        // eslint-disable-next-line local/page-singleton -- ZKM-1778
        return getConfig().network
      },
      get endpointScope() {
        // eslint-disable-next-line local/page-singleton -- ZKM-1778
        return getConfig().nodeEndpointDigest
      },
      catchUp: syncCatchUp,
      teeSignerSource: page.teeSignerSource,
      get activeSince() {
        // eslint-disable-next-line local/page-singleton -- ZKM-1778
        return activeTabSince()
      },
      // eslint-disable-next-line local/page-singleton -- ZKM-1778
      withdrawalRails: () => withdrawalRails(getConfig()),
      custody: registrationCustody,
      registrationCommitted: (changes) => registrationFunnel(fireOnboardingEvent)(changes),
      features: sessionTasks,
      page,
      rollup: page.rollup,
      ...(namespace.id
        ? {
            sipaProcessingObserver,
            signIn: {
              storageId: namespace.id,
              auth: (ready: ObsidionWallet) => walletAuth(page.auth, ready, accountsOfSession),
              createToken,
              handoff,
              previousAccount: getPreviousAccountWatcher(),
            },
          }
        : {}),
    }
  }
