// The signed-in account's Session: front-core's stores and the shared Tasks, over the mobile page.
import { CLAIM_FPC_FUNDING } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import { bridgeByPortal, deploymentMultiStepExecutor } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  bridgeInRebuild,
  createChainReads,
  createClock,
  createRequests,
  createSignupStash,
  createSubscriptionChecks,
  backupAddEndingReports,
  balanceScope,
  bestEffort,
  balanceMovingNow,
  fleetSignerConnector,
  broadcastState,
  chainClock,
  assetMarkets,
  assetPrices,
  claimReversalReports,
  coinmarketcapMarket,
  defillamaPrices,
  ensContactNames,
  l1EnsClient,
  createClaims,
  createXmtpCatchUp,
  derived,
  directPayout,
  etherfiDeps,
  etherfiVerdicts,
  fasterOffers,
  fixed,
  highFees,
  incomingRequestTrim,
  keyedService,
  linkStatuses,
  linkVouchers,
  investLine,
  loadFasterWithdrawal,
  memoryStore,
  mergedRows,
  notificationStamps,
  oneKeyBalances,
  openSession,
  openSipaDiscovery,
  openSipaKeys,
  pageFpcRefuel,
  pageSpeedupEstimator,
  pageTicketOffer,
  pageTokenServices,
  railRows,
  registrationFunnel,
  reorg,
  reorgReports,
  REORGED,
  resolverDeployments,
  readSponsoredAllowance,
  rotationView,
  sponsorDeps,
  sponsoredAllowance,
  SAVINGS_ESTIMATE_TICK_MS,
  savingsMoveTimings,
  spotPrices,
  selectContactDirectory,
  selectEntry,
  simulateSwapForTuple,
  sipaBroadcasts,
  sponsoredRail,
  stageIdentity,
  swapQuotes,
  syncCatchUp,
  tokenMetadata,
  trackerRails,
  UpgradeActivity,
  withdrawalReads,
  withFeePayer,
  type AddressScreener,
  type BalanceEntry,
  type BalanceStore,
  type Claims,
  type CorePage,
  type DepositTokensConfig,
  type DirectPayout,
  type FasterOffer,
  type FeePayerEntry,
  type Namespace,
  type Page,
  type RailQuery,
  type ReadonlyStore,
  type Requests,
  type SponsoredAllowance,
  type RecordSet,
  type RegistryTagResolution,
  type Session,
  type SignupStash,
  type SipaDeposit,
  type SipaProcessingState,
  type SponsorSession,
  type StoredRecoveryMetadata,
  type SubscriptionChecks,
  type TeeSignerSource,
  type TrackerRails,
  type TicketDeviceKeys,
  type Transaction,
  type UpgradePricing,
  type ChainReadsConfig,
  type MoveQuotes,
  type openMoves,
  type InvestLine,
  type SavingsLine,
} from "@obsidion/front-core/headless"
import type { MovePrices } from "@obsidion/wallet-features/flows/savings/movePrice"
import type { BackupPasskeyDeps } from "@obsidion/wallet-features/flows/backupPasskey/backupPasskeyAdd"
import {
  backupFlowDeps,
  type BackupFlowAuth,
  type BackupFlowFront,
  type BackupFlowSession,
} from "@obsidion/wallet-features/flows/backupPasskey/backupFlowDeps"
import { backupRotationWork } from "@obsidion/wallet-features/flows/backupPasskey/backupRotationTask"
import { backupAddReleases } from "@obsidion/wallet-features/flows/backupPasskey/backupAddTime"
import { rotationExecutor } from "@obsidion/wallet-features/flows/broadcasts/rotationBroadcastExecutor"
import { readAllowanceUsage } from "@obsidion/wallet-features/flows/broadcasts/readAllowanceUsage"
import {
  accountKeys,
  readKeysOnDone,
} from "@obsidion/wallet-features/flows/backupPasskey/accountKeys"
import type { AccountHistory } from "@obsidion/wallet-features/flows/backupPasskey/accountHistory"
import { absent, accountPrefix, homeOf, refuse, stageHome } from "../platform/mobilePlatform"
import { markWalletOpened } from "../platform/walletStore"
import { secondKeyMap, type SecondKey } from "../platform/secondKey"
import { base64UrlToBytes } from "@obsidion/passkey-web"
import { walletOpenedReport } from "@obsidion/wallet-features/flows/identity/walletOpenedReport"
import type { Features, HoldingWords } from "@obsidion/config-client"
import {
  acrossBridgeOut,
  bridgeOutQueries,
} from "@obsidion/wallet-features/flows/withdraw/bridgeOutQuote"
import { acrossBridge, bridgeChainClients } from "@obsidion/wallet-features/flows/walletChains"
import { withdrawReports } from "@obsidion/wallet-features/flows/withdraw/withdrawReports"
import { executorReleases } from "@obsidion/wallet-features/flows/withdraw/swapRecovery"
import { moveReports } from "@obsidion/wallet-features/flows/savings/moveReports"
import { openMessaging } from "@obsidion/wallet-features/flows/contacts/inbox"
import { createContactsByL2 } from "@obsidion/wallet-features/flows/contacts/inboxPorts"
import { l1HistoryContacts } from "@obsidion/wallet-features/flows/contacts/l1HistoryContacts"
import { verifyTag } from "@obsidion/wallet-features/flows/contacts/registryResolution"
import { broadcastGate } from "@obsidion/wallet-features/flows/broadcasts/broadcastGate"
import type { RegistrationPayloads } from "@obsidion/wallet-features/flows/broadcasts/registrationExecutor"
import { slotExecutor } from "@obsidion/wallet-features/flows/broadcasts/slotExecutor"
import { createSipaAddresses } from "@obsidion/wallet-features/flows/deposit/sipaAddresses"
import { bridgeFills } from "@obsidion/wallet-features/flows/deposit/bridgeChains"
import {
  bridgeFillDetectors,
  type FillDetectorConfig,
} from "@obsidion/wallet-features/flows/bridgeFillDetectors"
import { sipaPipeline } from "@obsidion/wallet-features/flows/deposit/sipaTasks"
import { backupChainReads } from "@obsidion/wallet-features/flows/backupPasskey/backupPasskeyFacts"
import {
  readOneKeyAccount,
  sharesUsd,
} from "@obsidion/wallet-features/flows/backupPasskey/backupMoveTokens"
import { PreviousAccountWatcher } from "@obsidion/wallet-features/flows/backupPasskey/previousAccountWatcher"
import { previousAccountTasks } from "@obsidion/wallet-features/flows/backupPasskey/previousAccountTasks"
import { registrationCustody } from "@obsidion/wallet-features/flows/registration/openRegistration"
import {
  registrationWork,
  type RegistrationParts,
} from "@obsidion/wallet-features/flows/registrationWork"
import {
  activityReads,
  contactActivity,
  feedBase,
  feedSources,
} from "@obsidion/wallet-features/flows/feedSources"
import { depositTokenReads, slotGrids } from "@obsidion/wallet-features/flows/pageChain"
import {
  bell,
  bellRows,
  notificationSources,
} from "@obsidion/wallet-features/notifications/notifications"
import {
  readLinkStatus,
  type LinkStatus,
  type LinkStatuses,
} from "@obsidion/wallet-features/flows/paylink/linkStatus"
import { linkVoucherUses } from "@obsidion/wallet-features/flows/paylink/paylinkExit"
import { paylinkTuple } from "@obsidion/wallet-features/flows/paylink/paylinkSource"
import { TICKET_CLAIM_IO, ticketClaim } from "@obsidion/wallet-features/flows/paylink/ticketClaim"
import {
  sessionTasks,
  type AccountReads,
  type SessionFront,
} from "@obsidion/wallet-features/flows/sessionTasks"
import { sessionShortLinks } from "@obsidion/wallet-features/flows/requests/shortLinks"
import {
  splitArrivals,
  splitReads,
  splitTasks,
} from "@obsidion/wallet-features/flows/splits/splits"
import {
  payDetailsPublish,
  payDetailsRebuild,
} from "@obsidion/wallet-features/flows/payDetails/payDetails"
import {
  rescanWithdrawals,
  withdrawalRescan,
  type RescanDeps,
  type WithdrawAuth,
} from "@obsidion/wallet-features/flows/withdraw/withdrawGateway"
import { shareRescanTokens } from "@obsidion/wallet-features/flows/savings/movesSession"
import {
  investRescanTokens,
  investWithdrawQuotes,
} from "@obsidion/wallet-features/flows/withdraw/investWithdrawFlow"
import type { PreparedTicket } from "@obsidion/wallet-features/flows/onboarding/goldenTicket"
import type {
  PaylinkSession,
  PendingDepositsDevice,
} from "@obsidion/wallet-features/flows/paylink/sponsoredPaylink"
import {
  normalizePubkeyHex,
  type AlphaAuthProvider,
  type createNode,
  type ObsidionAccount,
  type ObsidionWallet,
  type RecoveredPaylinkParams,
  type RecoveryMetadata,
  type TokenService,
} from "@obsidion/sdk"
import type { WebXmtpEnv } from "@obsidion/front-core/opfs"
import type { AssetWords } from "@obsidion/config-client"
import type { Hex } from "viem"
import type { EngineBalance } from "../protocol"
import { followDepositsReplay, type DepositsReplay } from "./depositsReplay"
import { dayChanges, fetchWithin, onceRead, PRICE_READ_WAIT_MS } from "./invest"
import { pageMessaging } from "./messaging"
import { dropSavedWait, movesBackLanded, savingsWork, type RebuiltMove } from "./savings"
import { scanDiscovery } from "./scanDiscovery"
import { withdrawalRecheck } from "./withdrawalRecheck"

/** Front-core's page, with what a Session reads of it beside. */
export type MobilePage = ReturnType<typeof mobilePage>

declare module "@obsidion/front-core/headless" {
  interface SessionParts {
    page: MobilePage
    auth: MobileAuth
    subscriptionChecks: SubscriptionChecks
    device: ReadonlyStore<MobileDevice>
    accountSync: AccountSync
    requests: Requests
    signup: SignupStash
    registrationPayloads: RegistrationPayloads
    registrationRecovery: RegistrationParts["registrationRecovery"]
    confirmTag: RegistrationParts["confirmTag"]
    registrationAsk: RegistrationParts["registrationAsk"]
    owedRegistration: RegistrationParts["owedRegistration"]
    /**
     * The Session's claims of paylinks, which the claim sheet (`src/app/linkClaim.ts`) and the
     * ticket claim share.
     */
    claims: Claims
    /** The page's reads of each paylink's status, which a claim flow follows. */
    linkStatus: LinkStatuses
    /** Holds an address's registration broadcast while a ticket's claim sends it in its own burn. */
    holdBroadcast: PaylinkSession["holdBroadcast"]
    /** What a ticket's claim rebuilds the registration's broadcast with, from the registration's work. */
    registrationFront: PaylinkSession["registrationFront"]
    moveCommands: ReturnType<typeof openMoves> | null
    savingsLine: ReadonlyStore<SavingsLine>
    /** Whether Savings holds every move read back from the chain. */
    savingsMovesRead: ReadonlyStore<boolean>
    investLine: ReadonlyStore<InvestLine>
    moveQuote: MoveQuotes | null
    movePrice: MovePrices
    fasterOffer: FasterOffer
    /** Whether the Savings moves and withdrawals replayed, which a re-root to a key set waits on. */
    savingsReplayed: ReadonlyStore<boolean>
    /** The sponsored rail's allowance, which a key's add counts its sends against. */
    sponsoredAllowance: SponsoredAllowance | null
    /** Whether the account still waits to ride the sponsored rail, which a key's add waits on. */
    railPending: RailQuery
    /** Runs the broadcasts Task now, for the deposit address someone waits on. */
    wakeBroadcasts: () => void
  }
}

/** What the app reads of the account's chain sync. */
export interface AccountSync {
  /** The account's transfers, newest first, with this device's own sends as their Operations. */
  transactions: ReadonlyStore<RecordSet<Transaction>>
  balance: ReadonlyStore<EngineBalance | undefined>
  /** Settles once the balance read lands, or at once while the page is hidden. */
  refresh(): Promise<void>
}

/** What the account's sync reads of the sign-in that opened it. */
export interface AccountSyncDeps {
  /** Main's symbol and decimals, which the shown balance carries. */
  display: { symbol: string; decimals: number }
  /** A fresh registry read of a name, for the names a transfer carries. */
  resolveTag(tag: string): Promise<RegistryTagResolution>
  /** A rebuilt link's address. */
  linkFor(params: RecoveredPaylinkParams): string
}

/**
 * The profile's Savings portals, the holdings Savings lists in order, and each one's words; the
 * deployment's default where unlisted.
 */
export interface SavingsProfile extends ChainReadsConfig {
  holdings: readonly string[] | undefined
  holdingCopy: Readonly<Record<string, HoldingWords>>
}

/**
 * The signed-in passkey: its keys pay a sponsored send, its secret makes a paylink, and it moves
 * the account to a key set when a key is added. `end` runs as its Session closes.
 */
type MobileAuth = SponsorSession &
  Pick<WithdrawAuth, "getSecretKey"> &
  Omit<BackupFlowAuth, "sessionKeys"> & {
    /** The passkey that signed in. */
    credentialId: string
    end(): void
  }

/**
 * What a Session reads of `page` beyond front-core's page. Each read builds on its first use.
 * `profile` names and orders the tokens a deposit address takes, the vaults its Savings portals
 * define, the holdings Savings lists with each one's words, and the investing assets, as the
 * profile has them, with each investing asset's words. Its `features` are the features document's,
 * which name the bridge whose fills fund a deposit, and `featuresUnread` says that document's store
 * could not be reached. `pricesUrl` and `marketUrl` are the wallet proxy's routes Invest's prices
 * and market figures are read from; without them Invest shows none.
 * `profileRollupVersion` is the profile's rollup, which tells a paylink made on a retired one.
 * `node` is the page's node client, which reads the rollup's slot grid.
 * `screener` checks a withdrawal's recipient against the policy oxide's relayer enforces.
 * `features` also names the chains a withdrawal can land on beside Ethereum.
 * `ticketKeys` are the phone's ticket keys, read already.
 */
export function mobilePage(
  page: Page,
  profile: Pick<DepositTokensConfig, "assets" | "portals"> &
    SavingsProfile &
    Pick<CorePage["config"], "invest"> &
    FillDetectorConfig & {
      features: Features
      featuresUnread: boolean
      investCopy: Readonly<Record<string, AssetWords>>
      pricesUrl?: string
      marketUrl?: string
    },
  profileRollupVersion: string,
  node: ReturnType<typeof createNode>,
  screener: AddressScreener,
  ticketKeys: ReadonlyStore<TicketDeviceKeys>,
) {
  const { query, now, visible, wallet, config } = page
  const { features } = profile
  const bridgeChainClient = bridgeChainClients({ features })
  const reads = createChainReads(
    profile,
    {
      query,
      client: page.chain.l1Client,
      now,
      bridgeChainClient,
      ensClient: () => l1EnsClient(config),
      recordedRowToken: refuse("recorded SIPA row"),
    },
    page.chain,
  )
  const across = acrossBridge({ features })
  const executorReads = {
    ...withdrawalReads(page.chain.l1Client, query),
    /** The pinned deployment's `MultiStepExecutor`, as the web's page chain reads it. */
    async multiStepExecutor(tuple: OxideEnvTuple) {
      const { deployment } = await page.chain.oxideDeployment.read()
      return bridgeByPortal(deployment, tuple.portal)
        ? deploymentMultiStepExecutor(deployment.features ?? [])
        : undefined
    },
  }
  const speedupEstimator = pageSpeedupEstimator(wallet, config, now)
  // One co-signer per fleet and portal domain, as the web's page chain keeps them.
  const connect = fleetSignerConnector(config.l1RpcUrl, config.l1Chain)
  const fleetSigners = keyedService(
    "fleetSigner",
    { retry: "manual" },
    ([fleet, portal]: [string, Hex]) => connect(fleet, portal),
  )
  const unpriced = (): never => {
    throw new WalletError("price.unavailable", "the build names no price or market route")
  }
  const prices = assetPrices(
    query,
    profile.pricesUrl
      ? defillamaPrices(profile.pricesUrl, now, fetchWithin(PRICE_READ_WAIT_MS))
      : { price: unpriced, dayChange: unpriced, chart: unpriced },
  )
  const chain = {
    ...page.chain,
    holdings: reads.holdings,
    spotHoldings: reads.spotHoldings,
    spotAssets: reads.spotAssets,
    savingsPrices: reads.savingsPrices,
    holdingPrice: reads.holdingPrice,
    ensName: reads.ensName,
    withdrawalRails: () => rails(),
    ...executorReads,
    /** What a direct burn from the pinned deployment pays, such as a paylink ticket's. */
    activeWithdrawalExecutor: query<[], DirectPayout>("activeWithdrawalExecutor", {
      load: async (signal) => directPayout(executorReads, await page.chain.oxideTuple.read(signal)),
    })(),
    /** The deployment a paylink in `token` was made on, which a link's note must name. */
    paylinkTuple: query<[string], OxideEnvTuple>("paylinkTuple", {
      load: (token) => paylinkTuple({ config, chain: page.chain }, token),
    }),
    /** The co-signer of `token`'s deployment, which a burn out of Savings needs. */
    async teeSignerOfToken(token: string) {
      const [bridge, { portal }] = await Promise.all([
        page.chain.bridgeOfToken(token).read(),
        page.chain.tokenImmutablesOf(token).read(),
      ])
      // The page has no enclave override, so the deployment's own router, as Main's co-signer.
      return fleetSigners(bridge.enclaveUrl, portal.toString() as Hex).ready()
    },
  }
  const facts = { config: { ...config, features }, chain }
  // The page bridges out of Main alone, so every token's deployment is the active one.
  const bridgeOut =
    across &&
    acrossBridgeOut(facts, {
      tupleOf: () => page.chain.oxideTuple.read(),
      client: bridgeChainClient,
    })
  const bridgeOutOf = (provider: string) => (provider === "across" ? bridgeOut ?? null : null)
  const rails = keyedService<[], TrackerRails | null>(
    "withdrawalRails",
    { retry: "manual" },
    async (_args, _inputs, signal) =>
      trackerRails(page.chain.l1Client(), await page.chain.oxideTuple.read(signal), bridgeOutOf),
  )
  const mobile = {
    ...page,
    // The page reads no retired rollup.
    config: {
      ...config,
      ...profile,
      sourceRollups: undefined,
      profileRollupVersion,
    },
    chain,
    /** The chains a withdrawal lands on beside Ethereum, and their quotes: none without Across. */
    bridge: bridgeOutQueries(query, facts, { bridgeOut: bridgeOutOf }),
    screener,
    /** Each address's code, nonce and ETH on the L1, which a withdrawal's gas offer reads. */
    l1AddressActivity: reads.l1AddressActivity,
    /** Whether an address is an ether.fi Cash account, read again on every read, as the web's page keeps it. */
    etherfiVerdict: etherfiVerdicts(query, () => etherfiDeps(config, () => page.chain.l1Client())),
    /**
     * The swap simulations a withdrawal to USDC or USDT prices its payout with, as the web's page
     * keeps them. The page prices no paylink's token.
     */
    swapQuote: swapQuotes(query, {
      active: (signal) => page.chain.oxideTuple.read(signal),
      token: refuse("paylink token deployment"),
      simulate: (args, tuple) =>
        simulateSwapForTuple(args, tuple, { config, chain: executorReads }),
    }),
    // The fee reads the web's Home warns on. The page reads only whether fees are above the ClaimFPC's cap.
    highFees: highFees(
      query,
      { network: config.network, publicClient: page.chain.l1Client },
      wallet,
      page.contractService,
    ),
    savingsMoveTiming: savingsMoveTimings(query, { wallet, speedupEstimator }),
    /** What a faster withdrawal costs, which a key's add prices its funding with. */
    speedupEstimator,
    savingsEstimateClock: createClock(SAVINGS_ESTIMATE_TICK_MS, now, visible),
    /** An investing asset's dollar price, its change over a day and its chart, by DefiLlama coin. */
    assetPrices: prices,
    /** An investing asset's market cap, volume and supply, by CoinMarketCap id. */
    assetMarkets: assetMarkets(
      query,
      profile.marketUrl ? coinmarketcapMarket(profile.marketUrl) : unpriced,
    ),
    /** The dollar price of each of the deployment's investing assets, each read on its own. */
    spotPrices: spotPrices(query, onceRead(reads.spotAssets), prices),
    /** Each investing asset's change over a day, which Invest's price shows. */
    dayChanges: dayChanges(query, onceRead(reads.spotAssets), prices),
    /** What a deposit address takes for each intent, as the web's page reads it. */
    depositTokens: depositTokenReads(query, { config: { ...config, ...profile }, chain }),
    tokenServices: pageTokenServices(wallet),
    // The app redeems no paylink ticket at sign-up.
    preparedTicket: absent<PreparedTicket>("paylink ticket"),
    /** Whether the claim server issues paylink tickets, and on what terms. */
    ticketOffer: pageTicketOffer(query, config.accountServiceUrl),
    /** The phone's ticket keys, which a paylink's signup binds its account in. */
    ticketKeys,
    /** The chain's seconds, which place a paylink's claim window. */
    chainClock: chainClock(query, wallet, now),
    /** The rollup's slot grid, which places the block that opens a paylink's claim window. */
    slotGrid: slotGrids(query, () => node),
    /** A split by its link's seed (0x-hex), read every minute while the split link's sheet shows. */
    splitOf: splitReads(query, () => node),
    /** The same split, read every few seconds until it lands: a link opened before its publish. */
    splitArrivalOf: splitArrivals(query, () => node),
    fpcRefuel: pageFpcRefuel(
      wallet,
      {
        publicClient: page.chain.l1Client,
        threshold: CLAIM_FPC_FUNDING[config.network].refuelBelow,
      },
      page.chain,
    ),
  }
  /**
   * Each paylink's status, read again while the claim sheet follows it. The page reads it on its own
   * wallet, before a sign-in and in the account's Session alike.
   */
  const linkStatus: LinkStatuses = linkStatuses(
    query,
    { wallet, contractService: page.contractService },
    (fragment, held: LinkStatus | undefined, signal, chain) =>
      readLinkStatus(
        { wallet, contractService: page.contractService, page: mobile },
        chain,
        fragment,
        held,
        signal,
      ),
  )
  /** The sponsored transactions each paylink's escrow still holds, read afresh by each new reader. */
  const vouchers: ReturnType<typeof linkVouchers> = linkVouchers(
    query,
    { wallet, contractService: page.contractService },
    (fragment, token, chain) => linkVoucherUses({ page: mobile }, chain, fragment, token),
  )
  return { ...mobile, linkStatus, linkVouchers: vouchers }
}

/** The page watches no previous account, so Settings has no account history to show. */
const NO_HISTORY = memoryStore<AccountHistory>({ kind: "none" }).readonly
/** The page keeps no deposit while a sweep processes it. */
const NOTHING_WAITS = memoryStore<ReadonlyMap<string, SipaProcessingState>>(new Map()).readonly
/** The page runs no upgrade, so the bell values none. */
const NO_PRICING = memoryStore<UpgradePricing>({ settled: true }).readonly
/** The page offers no move from the previous account, so the bell reports none of its funds. */
const NO_PREVIOUS_MOVE = memoryStore(undefined).readonly

/**
 * Main's stored read as the app shows it: complete once read after the deposits settled. A read
 * stamped in the same millisecond may have started before it.
 */
export function shownBalance(
  read: BalanceEntry | undefined,
  settled: number | undefined,
  token: { symbol: string; decimals: number },
): EngineBalance | undefined {
  if (!read) return undefined
  return {
    atomic: read.atomic.toString(),
    ...token,
    complete: settled !== undefined && (read.readAt ?? 0) > settled,
  }
}

/**
 * From when a balance read counts as complete: once the claim replayed every swept deposit, or the
 * wait for that replay ran out, and none to `account` waits on L2; after `readsFrom`. A deposit to
 * a rotated wallet's previous account never lands in this balance.
 */
export function depositsSettled(
  replayedOrWaited: boolean,
  deposits: { records: readonly Pick<SipaDeposit, "phase" | "recipientL2Address">[] },
  readsFrom: number | undefined,
  account: string,
): number | undefined {
  const own = account.toLowerCase()
  const waits = deposits.records.some(
    (d) => d.phase === "pendingClaim" && d.recipientL2Address.toLowerCase() === own,
  )
  if (!replayedOrWaited || waits) return undefined
  return readsFrom ?? 0
}

/**
 * The balance's Store. A balance above $0 waits for the deposits' replay a minute at most, so a
 * deposit scan that keeps failing cannot hold it. A $0 is `rebuilding` until the replay itself ran
 * and the moves back from Savings landed: before that, the account's money may be in one still to be
 * read.
 */
export const accountBalance = (
  reads: {
    balances: BalanceStore["view"]
    deposits: ReadonlyStore<Parameters<typeof depositsSettled>[1]>
    replay: ReadonlyStore<DepositsReplay>
    /** The Savings moves, once this session read them back from the chain. */
    moves: ReadonlyStore<readonly RebuiltMove[] | undefined>
    readsFrom: ReadonlyStore<number>
  },
  main: {
    /** The account's scope of the balance store. */
    scope: string
    token: string
    address: string
    /** A sign-up on this page made the account, so it has no past money to read. */
    isNew: boolean
    display: AccountSyncDeps["display"]
  },
): ReadonlyStore<EngineBalance | undefined> =>
  derived(
    [reads.balances, reads.deposits, reads.replay, reads.moves, reads.readsFrom] as const,
    (balances, deposits, replay, moves, readsFrom) => {
      const read = selectEntry(balances, main.scope, main.token)
      const known =
        !read ||
        read.atomic > 0n ||
        main.isNew ||
        (replay === "ran" && !!moves && movesBackLanded(moves, read.readAt ?? 0))
      const settled = known && replay !== "running"
      const shown = shownBalance(
        read,
        depositsSettled(settled, deposits, readsFrom, main.address),
        main.display,
      )
      return shown && !known ? { ...shown, rebuilding: true } : shown
    },
  )

/** The page's pieces of a key's rotation flow, as the web's are. */
const ROTATION_FRONT: BackupFlowFront = {
  // The account's signer throws this when the person closes the passkey sheet.
  declined: (error) => error instanceof WalletError && error.code === "aborted",
  linkFragmentOf: (paylink) => {
    const i = paylink.indexOf("#")
    return i >= 0 && i < paylink.length - 1 ? paylink.slice(i + 1) : null
  },
  credentialIdBytes: base64UrlToBytes,
}

/** What a Session reads of the device. */
type MobileDevice = PendingDepositsDevice &
  TicketDeviceKeys & {
    passkeyMap: string | null
    credentialId: string | null
    /** Where the Session keeps its records, which a re-root's save writes to. */
    namespace: Namespace
  }

/**
 * The Session's device: the phone's ticket keys, a passkey map that names only a sign-up's second
 * key, as the app remembers the account's tag itself, no parked deposit, which only the web's e2e
 * funding does, the passkey that signed in, and the Session's namespace.
 */
const mobileDevice = (
  keys: ReadonlyStore<TicketDeviceKeys>,
  passkeyMap: string | null,
  credentialId: string,
  namespace: Namespace,
): ReadonlyStore<MobileDevice> =>
  derived([keys] as const, (ticket) => ({
    ...ticket,
    pendingDeposits: null,
    passkeyMap,
    credentialId,
    namespace,
  }))

/** The page's part of each Session. */
const mobileFront =
  (
    page: MobilePage,
    auth: MobileAuth,
    /** Main, and the account's scope of the balance store, where the scan writes Main's read. */
    main: { token: TokenService; scope: string },
    sync: AccountSyncDeps,
    /** The XMTP network the config profile names, which the account's client joins. */
    xmtpEnv: WebXmtpEnv,
    /** The device's passkey map, which names a sign-up's second key for its registration. */
    passkeyMap: string | null,
    /** The sign-up on this page made the account. */
    isNew: boolean,
  ): SessionFront =>
  (core, accountScan, { fees, operations }) => {
    const { account, balanceStore, contacts, transfers, milestones } = core
    const device = mobileDevice(page.ticketKeys, passkeyMap, auth.credentialId, core.deps.namespace)
    const accountAddress = core.deps.openedAddress()
    if (!account || !balanceStore || !contacts || !accountAddress)
      throw new WalletError("invariant", "the Session has no account")
    // Built already: the Session's token waits until a payment or a request to a contact asks for it.
    const token = fixed("scanToken", main.token)
    /** Whether the moves replay ran, so the feed shows the moves another device made. */
    const movesReplayed = memoryStore(false)
    // The web Session's wiring in wallet-features' sessionFront.ts `views()`, which is private to it.
    const reads = activityReads(transfers, core.paylinks, core.operations)
    const requests = createRequests({
      db: core.db,
      // A request this device paid is paid by its send's operation.
      payments: derived(
        [mergedRows([reads.paying, reads.transfers]), core.sipaDeposits.view] as const,
        (rows, sipa) => ({
          rows: rows.records,
          deposits: sipa.records,
          loaded: rows.loaded && sipa.loaded,
          failed: rows.failed || sipa.failed,
        }),
      ),
      milestones,
    })
    const base = feedBase(
      requests,
      core.withdrawals,
      core.sipaDeposits,
      core.bridgeIns,
      NOTHING_WAITS,
      core.paylinks,
      core.operations,
      core.moves,
      movesReplayed.readonly,
      derived([milestones.sync], (sync) => sync.syncing),
      {
        upgrades: core.rollup.upgrades,
        oldVersionWithdrawals: core.rollup.oldVersionWithdrawals(),
      },
      rotationView(core),
      page.wallClock,
    )
    const homeRows = mergedRows([transfers.view, reads.pending, reads.paying, reads.transfers])
    const { notifications } = core
    const bellSources = notificationSources(
      base,
      bellRows(transfers, core.paylinks, notifications, reads.open, page.now),
      core.identity,
      milestones,
      core.registrations.view,
      core.operations,
      core.savedPreviousAccount.address,
      NO_PREVIOUS_MOVE,
      requests,
      derived([contacts.view], selectContactDirectory),
      core.bugReports.list,
    )
    const transactions = mergedRows([transfers.where("time", { reverse: true }), reads.transfers])
    const scanReads: AccountReads = {
      account,
      token,
      balanceStore,
      resolveTag: sync.resolveTag,
      contactsByL2: () => createContactsByL2(contacts),
      endpointScope: () => undefined,
      secretKey: () => auth.getSecretKey(),
      lastFeeSponsor: page.sponsors.lastFeeSponsor,
      linkFor: sync.linkFor,
    }
    const { scan, paylinks } = accountScan(scanReads)
    // What the deposit Tasks tell the shown balance: how far their replay got, and the time a read
    // must follow, the Session's start until a claim reads the balance again.
    const depositsReplay = followDepositsReplay(milestones)
    const readsFrom = memoryStore(page.now())
    const sipaKeys = openSipaKeys(page, core.wallet, account, () => auth.getSecretKey())
    const sipaDiscovery = openSipaDiscovery(page, core.wallet, core.contractService)
    const sipaScanDiscovery = scanDiscovery({
      wallet: core.wallet,
      contractService: core.contractService,
      rows: () => railRows(page),
      discovery: sipaDiscovery,
    })
    const subscriptionChecks = createSubscriptionChecks(page.query)
    /** Whether the withdrawal rescan sighted a burn the moves may own. */
    const sighted = memoryStore(false)
    /** The core with what a sponsored broadcast reads beside it. */
    const sponsored = {
      ...core,
      page,
      auth,
      subscriptionChecks,
      oweFpcRefuel: fees.oweFpcRefuel,
    }
    const wakeBroadcasts = () => void core.wake(broadcasts.task)
    // What a key's add reads before it starts: the keys L1 lists, and the rail's allowance.
    const keys = accountKeys(page.query, {
      page,
      auth,
      device,
      wallet: core.wallet,
      contractService: core.contractService,
    })
    const sponsorOn = (signal?: AbortSignal) => sponsorDeps({ ...sponsored, sipaDiscovery }, signal)
    const allowance = sponsoredAllowance(
      page.query,
      async (signal) => readSponsoredAllowance(await sponsorOn(signal)),
      async (read, signal) => readAllowanceUsage(await sponsorOn(signal), read),
    )
    /** The Session this front is part of, once `openSession` built it. */
    const member = memoryStore<Session | null>(null)
    // A key's add, saved as a rotation and moved on by its Task, as the web's Session does.
    const rotation = core.backupRotations
      ? backupRotationWork({
          rotations: core.backupRotations,
          operations: core.operations,
          identity: core.identity,
          wallet: core.wallet,
          contractService: core.contractService,
          account,
          session: member.readonly,
          wake: core.wake,
          now: page.now,
        })
      : null
    const deployments = resolverDeployments(page.query, page)
    const deposits = sipaPipeline({
      store: core.sipaDeposits,
      registrations: core.registrations,
      db: core.db,
      wallet: core.wallet,
      keys: sipaKeys,
      discovery: sipaScanDiscovery,
      deployments,
      account,
      token,
      milestones: depositsReplay.milestones,
      visible: page.visible,
      catchUp: core.deps.catchUp,
      custody: core.deps.custody(
        core.registrations.view,
        core.sipaDeposits.view,
        core.withdrawals.list,
      ),
      upgrades: core.rollup.upgrades,
      refreshBalance: () => {
        readsFrom.set(page.now())
        return scan.refreshBalance()
      },
      wakeBroadcasts,
      page,
    })
    // The claim that follows a scan waits out its own failures too.
    dropSavedWait(core.db, deposits.scan)
    dropSavedWait(core.db, deposits.claim)
    // ponytail: no pool of pre-broadcast addresses, so a background proof never runs unasked and a
    // new address shows only once its own proof lands. Add `sipaAddresses.pool` if that is too slow.
    const railPending = sponsoredRail(
      { wallet: core.wallet, account, contractService: core.contractService },
      sponsored,
    )
    const sipaAddresses = createSipaAddresses({
      page,
      store: core.sipaDeposits,
      wallet: core.wallet,
      keys: sipaKeys,
      discovery: sipaDiscovery,
      deployments,
      identity: core.identity,
      railPending,
      wakeBroadcasts,
      wake: core.wake,
    })
    const signup = createSignupStash(page.platform.storage.tabStash)
    const registration = registrationWork(
      {
        ...sponsored,
        registrationPayloads: new Map() satisfies RegistrationPayloads,
        namespace: core.deps.namespace,
        database: core.deps.database,
        device,
        signup,
      },
      {
        wallet: core.wallet,
        contractService: core.contractService,
        hasAccount: true,
        signedIn: () => true,
        wakeBroadcasts,
        railWatch: deposits.observedAt,
      },
    )
    const gate = broadcastGate(page.prover, page.now)
    const broadcasts = sipaBroadcasts<ObsidionWallet>({
      ...gate,
      executors: (wallet) => ({
        slot: slotExecutor(wallet, { ...sponsored, device, sipaKeys, sipaDiscovery }),
        rotation: rotationExecutor(wallet, { ...sponsored, device }),
        registration: registration.executor(wallet),
      }),
      wallet: core.wallet,
      db: core.db,
      store: core.sipaDeposits,
      operations: core.operations,
      txState: broadcastState,
      now: page.now,
    })
    const claims = createClaims()
    const holdBroadcast = (address: string) => {
      const release = broadcasts.hold(address)
      return () => {
        release()
        wakeBroadcasts()
      }
    }
    // A sign-out deletes the page's records, so each Session rebuilds the account's withdrawals.
    const rescanDeps: RescanDeps = {
      store: core.withdrawals,
      deployment: () => page.chain.oxideTuple.read(),
      l1Symbol: async (address) => (await tokenMetadata(page, address)).symbol,
      wake: () => void core.wake(core.withdrawalTracker),
      readExecutor: page.chain.withdrawalExecutorAt,
      multiStepExecutor: page.chain.multiStepExecutor,
      chain: page.chain,
      chainName: (chainId) =>
        acrossBridge(page.config)?.chains.find((c) => c.chainId === chainId)?.name,
      now: page.now,
      onSighted: () => sighted.set(true),
    }
    const rescan = rescanWithdrawals(rescanDeps)
    // Claims the link that paid for this account's ticket signup, once the link's window opens.
    const ticket = ticketClaim(
      {
        wallet: core.wallet,
        account,
        tokenService: token,
        teeSigner: core.teeSigner,
        contractService: core.contractService,
      },
      {
        ...sponsored,
        database: core.deps.database,
        device,
        namespace: core.deps.namespace,
        signup,
        claims,
        holdBroadcast,
        registrationPayloads: registration.parts.registrationPayloads,
        registrationFront: registration.parts.registrationFront,
      },
      {
        ...TICKET_CLAIM_IO,
        // A balance move holds the claim, as on the web. The page reads no older version, so no
        // upgrade lock holds it.
        open: async ({ backupRotations }, address) =>
          !(await balanceMovingNow(backupRotations, address)),
      },
    )
    const savings = savingsWork({ ...sponsored, account, token, balanceStore, sighted }, scan)
    // The tokens besides Main a withdrawal can burn: Savings' shares and the investing assets.
    const heldTokens = async (account: ObsidionAccount) => [
      ...(await shareRescanTokens(page, account)),
      ...(await investRescanTokens(page, account)),
    ]
    const rebuild = withdrawalRescan({ wallet: core.wallet, account, token }, rescan, heldTokens)
    // Reads whether a bridge's relayer funded each deposit, as the web's Session does, so a deposit
    // names the wallet that sent it. The page reads no other chain and asks no bridge, so a fill's
    // bridge-in counts what landed.
    const fundingReads = bridgeInRebuild({
      db: core.db,
      deposits: core.sipaDeposits,
      bridgeIns: core.bridgeIns,
      fills: bridgeFills(page, bridgeFillDetectors(page.config)),
      provider: () => undefined,
      origin: { token: refuse("bridge chain") },
      listsChain: () => false,
      listedSymbol: () => undefined,
      landingDecimals: async (token) => (await tokenMetadata(page, token)).decimals,
      now: page.now,
    })
    const stops: (() => void)[] = []
    // A rotated wallet's previous account, whose history Activity lists. Nothing here checks or
    // moves it.
    const previousAccount = new PreviousAccountWatcher({
      session: sponsored,
      saved: core.savedPreviousAccount,
      pipeline: deposits,
      savingsValue: (token, shares) => sharesUsd(page.chain, token, shares),
    })
    stops.push(() => previousAccount.stop())
    // The previous account's deposit addresses are read (so burns to them are skipped), or there is none.
    const previousDeposits = memoryStore(false)
    const savingsReplayed = derived(
      [rebuild.rescanned, savings.replayed],
      (rescanned, replayed) => rescanned && replayed,
    )
    const xmtpCatchUp = createXmtpCatchUp()
    /** Whether the account's first balance is read: the client's build waits for it, as the web's does. */
    const balanceRead = memoryStore(false)
    // The account's XMTP client and its inbox, while the app is in front and once the first balance
    // is read.
    const messaging =
      core.xmtpCursors && core.xmtpInbox
        ? openMessaging(
            pageMessaging({ env: xmtpEnv, clock: page, secretKey: () => auth.getSecretKey() }),
            {
              account,
              wallet: core.wallet,
              when: derived([page.visible, balanceRead.readonly], (front, read) => front && read),
              xmtpCatchUp,
              xmtpInbox: core.xmtpInbox,
              identity: core.identity,
              contacts,
              xmtpCursors: core.xmtpCursors,
              requests,
              verifyTag: (tag) => verifyTag(page, tag),
              now: page.now,
            },
          )
        : null
    // What the account's other ways to pay and its split bills read, as the web's Session builds it.
    const requesting = {
      ...sponsored,
      network: page.config.network,
      requests,
      sipaAddresses,
      xmtpClient: messaging?.client ?? null,
    }
    const fasterOffer = fasterOffers(
      page.query,
      { speedupEstimator: page.speedupEstimator },
      (_signal, { speedupEstimator }) =>
        loadFasterWithdrawal(core.burnDurations, page, speedupEstimator),
      page.now,
    )
    return {
      tasks: [
        scan.task,
        rebuild.task,
        withdrawalRecheck(
          { wallet: core.wallet, account, token },
          {
            first: rescan,
            fresh: () => rescanWithdrawals(rescanDeps),
            shares: heldTokens,
            now: page.now,
          },
        ),
        ...savings.tasks,
        deposits.check,
        deposits.scan,
        deposits.claim,
        fundingReads,
        broadcasts.task,
        paylinks.task,
        reorg({
          wallet: core.wallet,
          transfers,
          withdrawals: core.withdrawals,
          operations: core.operations,
          tracker: core.withdrawalTracker,
          now: page.now,
        }),
        notificationStamps(bellSources, page.wallClock, notifications, page.now),
        claimReversalReports(bellSources, notifications, page.now),
        reorgReports(
          transfers.where("reorged", REORGED),
          core.withdrawals.list,
          page.wallClock,
          notifications,
        ),
        backupAddEndingReports(bellSources, notifications),
        operations.provingMarks,
        operations.settle,
        operations.interruptedSweep,
        fees.refuels,
        incomingRequestTrim(requests),
        // Names each saved wallet the user left unnamed after its ENS name.
        ensContactNames(contacts, page.chain.ensName),
        // Saves each rebuilt withdrawal's recipient as an Ethereum wallet, as the web's Session does.
        l1HistoryContacts({
          db: core.db,
          contacts,
          withdrawals: core.withdrawals.list,
          deposits: core.sipaDeposits.view,
          moves: core.moves.view,
          ready: derived(
            [savingsReplayed, previousDeposits.readonly, deposits.scanComplete],
            (replayed, previous, scanned) => replayed && previous && scanned,
          ),
        }),
        ...registration.tasks,
        ticket,
        walletOpenedReport({
          account,
          database: core.deps.database,
          now: page.now,
          telemetry: page.platform.telemetry,
          markWalletOpened,
        }),
        // The web's withdraw funnel from each withdrawal's L1 leg, and the link claims it owes.
        withdrawReports({
          page,
          withdrawals: core.withdrawals,
          funnel: core.withdrawFunnel,
          claims: core.owedClaims,
          telemetry: page.platform.telemetry,
        }),
        moveReports({
          moves: core.moves,
          holdings: page.chain.holdings,
          telemetry: page.platform.telemetry,
          now: page.now,
        }),
        ...(messaging?.tasks ?? []),
        ...(core.payDetails
          ? [
              payDetailsRebuild({
                wallet: core.wallet,
                contractService: core.contractService,
                payDetails: core.payDetails,
                auth,
              }),
            ]
          : []),
        ...payDetailsPublish(requesting),
        ...splitTasks(requesting),
        ...(rotation ? [rotation.work.task] : []),
        ...previousAccountTasks({
          watcher: {
            locate: (ready) => previousAccount.locate(ready),
            registeredAddress: (ready) => previousAccount.registeredAddress(ready),
            readHistory: async (ready) => {
              const read = await previousAccount.readHistory(ready)
              if (read) previousDeposits.set(true)
              return read
            },
          },
          session: core,
          reads: scanReads,
          rescan: rescanDeps,
        }),
      ],
      named: registration.named,
      parts: {
        ...registration.parts,
        moveCommands: savings.moves,
        moveQuote: savings.moveQuote,
        movePrice: savings.movePrice,
        savingsLine: savings.line,
        savingsMovesRead: savings.movesRead,
        investLine: investLine(page, account, balanceStore),
        investWithdrawQuote: investWithdrawQuotes(page.query, page),
        fasterOffer,
        signup,
        auth,
        subscriptionChecks,
        device,
        requests,
        // Each request link's short link, which its first hand-out publishes, as the web's Receive.
        shortLinks: sessionShortLinks(sponsored, requests),
        claims,
        linkStatus: page.linkStatus,
        // Whether a late executor withdrawal's release runs, as the web's exit sheet reads it.
        executorRelease: executorReleases(page.query, {
          wallet: core.wallet,
          account,
          withdrawals: core.withdrawals,
          chain: page.chain,
        }),
        holdBroadcast,
        wakeBroadcasts,
        xmtpClient: messaging?.client ?? null,
        xmtpCatchUp: xmtpCatchUp.readonly,
        reads,
        feedBase: base,
        homeRows,
        feed: feedSources(base, homeRows),
        bell: bell(bellSources, NO_PRICING, notifications, page.wallClock),
        contactActivity: contactActivity(
          transfers,
          reads,
          requests,
          core.withdrawals,
          core.sipaDeposits,
        ),
        oneKeyBalances: oneKeyBalances(
          page.query,
          { wallet: core.wallet, contractService: core.contractService },
          (account, _signal, chain) => readOneKeyAccount(page.chain, chain, account),
        ),
        backupChainReads: backupChainReads(page.query, { ...core, page, auth }),
        backupPasskeyDeps: {
          // The engine builds a key's add itself, for a phone key or a backup passkey.
          add: refuse("backup passkey add through the web's sheet"),
          flow: ({ session, owner }) =>
            backupFlowDeps({
              session: session as BackupFlowSession,
              owner,
              // The engine opens the key set's account once the rotation saved its switch.
              switchAccount: () => {},
              front: ROTATION_FRONT,
            }),
        } satisfies BackupPasskeyDeps,
        backupRotation: rotation?.work ?? null,
        accountKeys: keys,
        accountHistory: NO_HISTORY,
        sponsoredAllowance: allowance,
        railPending,
        /** When a key's add has its funding back, by the funding's landing. */
        backupAddRelease: backupAddReleases(page.query, core.burnDurations, {
          wallet: page.wallet,
          speedupEstimator: page.speedupEstimator,
        }),
        // A re-root to a key set waits until the moves and withdrawals replayed.
        savingsReplayed,
        sipaKeys,
        sipaDiscovery,
        sipaPipeline: deposits,
        sipaAddresses,
        // The page funds no deposit from a connected wallet.
        fundDeposit: refuse("deposit funding"),
        accountSync: {
          transactions,
          balance: accountBalance(
            {
              balances: balanceStore.view,
              deposits: core.sipaDeposits.view,
              replay: depositsReplay.state,
              moves: savings.readBack,
              readsFrom: readsFrom.readonly,
            },
            {
              scope: main.scope,
              token: main.token.metadata.address,
              address: accountAddress,
              isNew,
              display: sync.display,
            },
          ),
          async refresh() {
            void core.wake(paylinks.task)
            await scan.refreshBalance()
          },
        },
      },
      // The page reads no older version, so nothing waits on its replay.
      started: (built) => {
        member.set(built)
        milestones.mark("oldVersionsRead")
        const closed = new AbortController()
        stops.push(() => closed.abort())
        void milestones.after({ movesReplayed: true }, closed.signal).then((over) => {
          if (over) movesReplayed.set(true)
        })
        void milestones.after({ firstBalance: true }, closed.signal).then((read) => {
          if (read) balanceRead.set(true)
        })
        depositsReplay.start(closed.signal)
        // A fresh PXE misses the notes of the senders discovery registers until it has them.
        void bestEffort("scan.incomplete", sipaDiscovery().ready())
        // A broadcast waits out the user's own proof, then runs.
        stops.push(
          page.prover.state.subscribe(() => gate.busy() || void core.wake(broadcasts.task)),
        )
        // The ticket claim runs as soon as what it waits on changes: the signup's registration and
        // burn, the Session's claims, a balance move, and the user's proofs it yields to.
        const wakeClaim = () => void core.wake(ticket)
        stops.push(
          page.prover.state.subscribe(wakeClaim),
          core.withdrawals.list.subscribe(wakeClaim),
          claims.state.subscribe(wakeClaim),
          core.registrations.view.subscribe(wakeClaim),
          ...(core.backupRotations ? [core.backupRotations.view.subscribe(wakeClaim)] : []),
        )
        // A finished add's key shows once the keys are read again.
        stops.push(readKeysOnDone(keys, rotationView(core), core.identity))
        // A record written while the rotation's Task waits on its cadence is resumed at once.
        if (rotation)
          stops.push(rotation.resumeKeys.subscribe(() => void core.wake(rotation.work.task)))
      },
      close: () => {
        for (const stop of stops) stop()
        savings.close()
        sipaKeys.close()
        sipaDiscovery.close()
        rotation?.work.deps.close()
        registration.close()
        messaging?.client.close()
        auth.end()
      },
    }
  }

export interface AccountSessionDeps {
  /** The account a sign-in built, which the Session holds. */
  account: ObsidionAccount
  /** Main's token, which the Session builds on. */
  token: TokenService
  /** The keys the account signs with, which a sponsored send's registration gate reads. */
  keys: NonNullable<Awaited<ReturnType<SponsorSession["sessionKeys"]>>>
  teeSignerSource: TeeSignerSource
  /** The account's @tag, which the scan records as its side of a transfer. */
  tag: string
  sync: AccountSyncDeps
  /**
   * The passkey that signed in: its credential, its key, every key the account lists, and whether
   * it is a backup the web wallet added.
   */
  passkey: { credentialId: string; pubkeyHex: string; passkeys: readonly string[]; backup?: true }
  /** The signed-in passkey's signer for the account of `passkeys`. */
  signerOver(passkeys: readonly string[]): AlphaAuthProvider
  /** The XMTP network the config profile names, which the account's client joins. */
  xmtpEnv: WebXmtpEnv
  /** While true, the Session's background tasks hold: a payment is sending. */
  held: ReadonlyStore<boolean>
  /** The sign-up on this page made the account, so it has no past deposit to read. */
  isNew: boolean
  /** A sign-up's second key, which the account's registration installs beside its passkey. */
  second?: SecondKey
}

/** Where the Session keeps, under the account's prefix, which account pays on each ClaimFPC. */
const FEE_PAYER = "feePayer"
/** Where the Session keeps, under the account's prefix, the records a re-root saved for a key set. */
const KEY_SET = "keySet/"

const keySetKey = (prefix: string, l2Address: string, credentialId: string) =>
  `${prefix}${KEY_SET}${l2Address.toLowerCase()}/${credentialId}`

export interface MobileAuthDeps
  extends Pick<AccountSessionDeps, "keys" | "passkey" | "signerOver"> {
  database: Pick<MobilePage["database"], "get" | "write">
  /** The Session's namespace: its prefix, and the address it was first opened for. */
  namespace: { prefix: string; home: string }
  /** The signed-in account's address. */
  address: string
}

/**
 * The signed-in passkey's part of a Session. Its record lists every key the account has, so
 * front-core's `sponsorAccounts` pays a rotated account's batches through the earlier one-key
 * account that holds the ClaimFPC note, and records that account here. Only the passkey that signed
 * in signs, a backup passkey included, or the phone key the account lists in its place.
 *
 * A key's add moves the account to a key set: the re-root saves the set's records here, and the
 * key set's address keeps this namespace, so a later open finds the add's unfinished move. Its
 * commit makes the set's signer the Session's, until the Session closes.
 */
export function mobileAuth({
  database,
  namespace,
  address,
  keys,
  passkey,
  signerOver,
}: MobileAuthDeps): MobileAuth {
  const { prefix, home } = namespace
  const key = prefix + FEE_PAYER
  let held = keys
  let generation = 0
  let ended = false
  const feePayers = async (reads: Pick<MobilePage["database"], "get">) => {
    const raw = await reads.get(key)
    return raw === undefined ? undefined : (JSON.parse(raw) as Record<string, FeePayerEntry>)
  }
  const signedIn = (credentialId: string) => {
    if (credentialId !== passkey.credentialId)
      throw new WalletError("invariant", "only the passkey that signed in acts on this device")
  }
  return {
    credentialId: passkey.credentialId,
    accountRecord: async (l2Address): Promise<RecoveryMetadata | undefined> => {
      if (l2Address.toLowerCase() !== address.toLowerCase()) {
        const saved = await database.get(keySetKey(prefix, l2Address, passkey.credentialId))
        return saved === undefined ? undefined : (JSON.parse(saved) as RecoveryMetadata)
      }
      const feePayer = await feePayers(database)
      return {
        credentialId: passkey.credentialId,
        l2Address: address,
        pubkey: passkey.pubkeyHex,
        isMskRoot: !passkey.backup,
        passkeySet: passkey.passkeys,
        ...(feePayer && { feePayer }),
      }
    },
    sessionKeys: async () => held,
    getSecretKey: async () => held.secretKey,
    providerFor: ({ credentialId, pubkeyHex, passkeys }) => {
      signedIn(credentialId)
      if (normalizePubkeyHex(pubkeyHex) !== normalizePubkeyHex(passkey.pubkeyHex))
        throw new WalletError("invariant", "the passkey that signed in has another key")
      return signerOver(passkeys)
    },
    recordFeePayer: async (credentialId, fpc, payer) => {
      signedIn(credentialId)
      await database.write(async (w) => {
        const record = {
          l2Address: address,
          pubkey: passkey.pubkeyHex,
          feePayer: await feePayers(w),
        }
        w.put(key, JSON.stringify(withFeePayer(record, fpc, payer)))
      })
    },
    holdsSession: (credentialId) => () => !ended && credentialId === passkey.credentialId,
    // The records of the set the account moves to, in the re-root's write. Its address keeps
    // this namespace.
    stageRecoveryMetadata: async (w, metas: readonly StoredRecoveryMetadata[]) => {
      for (const meta of metas) {
        w.put(keySetKey(prefix, meta.l2Address, meta.credentialId), JSON.stringify(meta))
        stageHome(w, meta.l2Address, home)
      }
    },
    // The page keeps no record it could have read from the chain.
    recordLearned: async () => {},
    commitSecret: async (input, stillOwns) => {
      if (ended || !stillOwns()) return false
      held = { ...held, ...input }
      return ++generation
    },
    sessionHeld: (committed) => !ended && committed === generation,
    end: () => {
      ended = true
    },
  }
}

/** Opens the Session of the account at `address`, over the records the page keeps for it. */
export async function openAccountSession(
  page: MobilePage,
  {
    account,
    token,
    keys,
    teeSignerSource,
    tag,
    sync,
    passkey,
    signerOver,
    xmtpEnv,
    held,
    isNew,
    second,
  }: AccountSessionDeps,
): Promise<Session> {
  const address = account.getAddress().toString()
  // An account a re-root moved keeps the namespace of the address it moved from.
  const home = await homeOf(page.database, address)
  const prefix = accountPrefix(home)
  await page.database.write(async (w) =>
    stageIdentity(w, prefix, { address, handle: tag, claimedAt: page.now() }),
  )
  const auth = mobileAuth({
    database: page.database,
    namespace: { prefix, home },
    address,
    keys,
    passkey,
    signerOver,
  })
  const session = await openSession({
    namespace: { id: home, prefix },
    database: page.database,
    leaving: page.leaving,
    wallet: page.wallet,
    contractService: page.contractService,
    visible: page.visible,
    held,
    // The transfer scan holds this one while it catches up, and Activity reads it.
    catchUp: syncCatchUp,
    teeSignerSource,
    sinceLoad: () => performance.now(),
    // No older build of the app kept records anywhere else.
    storagePrefixes: { root: "legacy/", sipaSlots: "legacy/sipa-slots/" },
    openedAddress: () => address,
    custody: registrationCustody,
    // The registration deposit's steps on the web's sign-up funnel, as the web wallet reports them.
    registrationCommitted: registrationFunnel((event, props) =>
      page.platform.telemetry.onboardingEvent(event, props),
    ),
    signIn: {
      storageId: home,
      auth: refuse("auth service"),
      createToken: async () => token,
      handoff: account,
    },
    rollup: {
      upgrades: UpgradeActivity.get({ getItem: async () => null, setItem: refuse("upgrade runs") }),
      oldVersionWithdrawals: () => memoryStore({ records: [], hydrated: true }).readonly,
    },
    features: sessionTasks(
      page,
      mobileFront(
        page,
        auth,
        {
          token,
          scope: balanceScope(page.config.network, account.getCompleteAddress().toString()),
        },
        sync,
        xmtpEnv,
        second ? secondKeyMap(second, address) : null,
        isNew,
      ),
    ),
    page,
  })
  // What a registration's claim and its rebuilds read: the passkey that signs for the account.
  await session.accountRecord?.apply({
    type: "saved",
    completeAddress: account.getCompleteAddress().toString(),
    signer: { credentialId: passkey.credentialId, pubkey: passkey.pubkeyHex },
  })
  return session
}
