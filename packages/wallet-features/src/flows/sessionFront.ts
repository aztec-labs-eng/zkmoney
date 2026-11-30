/**
 * A front's part of a session: the Tasks and parts of each domain over the session's core, which
 * `sessionTasks` joins to the shared ones. A front passes its page and what only it has, picks the
 * Task groups it runs, and adds the parts it types itself.
 */
import { WalletError } from "@obsidion/core/errors"
import type { Holding } from "@obsidion/core/oxide"
import {
  BroadcastDeferred,
  TransferEventScanner,
  bestEffort,
  bridgeInRebuild,
  oneKeyBalances,
  bridgeInTracker,
  createCatchUp,
  createRequests,
  createTagForwardResolver,
  backupAddEndingReports,
  claimReversalReports,
  derived,
  ensContactNames,
  linkStatuses,
  linkVouchers,
  liveStore,
  memoryStore,
  mergedRows,
  newLinkVouchers,
  notificationStamps,
  recordReorgOutcome,
  oldVersionWithdrawalTask,
  payerApprovals,
  previousAccountFind,
  previousAccountHistory,
  previousAccountScan,
  provingBusy,
  rebuildPaylinks,
  isMoveBurn,
  keyedService,
  moveQuotes,
  vaultSwapQuotes,
  vaultSwapTargets,
  openMoves,
  boundRails,
  recoverableRails,
  runnableRails,
  replayMoves,
  holdingUsd,
  settleMoves,
  sponsoredAllowance,
  readSponsoredAllowance,
  sponsorDeps,
  reorg,
  savingsLookup,
  sipaBroadcasts,
  type BalanceStore,
  type Contacts,
  type Loaded,
  type MoveRail,
  type AccountService,
  type Milestones,
  type NotificationSources,
  type OldVersionWithdrawal,
  type OxideResumeDeps,
  type PendingRegistrationRecord,
  type Prover,
  type ReadonlyStore,
  type Requests,
  type Task,
  type SipaBroadcastsDeps,
  type SignInDeps,
  type SipaProcessingState,
  type Service,
  type SponsoredAllowance,
  type SponsorParts,
  type FasterOffer,
  type RegistrationRecovery,
  type SavingsLine,
  type UpgradePricing,
  valueOf,
  fundingTransfers,
  chainPricing,
  healRegistrationDeposits,
  loadDepositDisplayFacts,
  tokenMetadata,
  refundedMoves,
  readL1DepositTokenBalance,
  resolverDeployments,
  openSipaDiscovery,
  openSipaKeys,
  createSubscriptionChecks,
  sponsoredRail,
  type RailQuery,
  registrationCandidates,
  seedRegistrationCandidates,
  chainFunding,
  broadcastState,
  fasterOffers,
  loadFasterWithdrawal,
  rotationView,
  savedRotations,
  RotationDriver,
  l1PublicClient,
  NO_SAVINGS,
  savingsLine,
  registrationAsk,
  type Page,
  type SessionCore,
  type Claims,
  type FundingPage,
  type RegistrationPage,
  type RegistrationSeedStores,
  type TokenServices,
  type WithdrawalSpeedupEstimator,
  STAGE_NOTHING,
} from "@obsidion/front-core/headless"
import {
  PaylinkService,
  createTransferEventSource,
  encodePaylinkInline,
  type ObsidionWallet,
  type TokenService,
} from "@obsidion/sdk"
import type { AccountReads, AccountScan, FrontWork, SharedWork } from "./sessionTasks"
import {
  previousMoveOf,
  selectAccountHistory,
  type AccountHistory,
} from "./backupPasskey/accountHistory"
import { backupAddReleases } from "./backupPasskey/backupAddTime"
import { accountKeys, readKeysOnDone } from "./backupPasskey/accountKeys"
import { readOneKeyAccount } from "./backupPasskey/backupMoveTokens"
import { PreviousAccountWatcher } from "./backupPasskey/previousAccountWatcher"
import { webAccountRecordState, type MigrationAuth } from "./migration/createWebMetadataMigration"
import { metadataRecordStates, oldVersionsByRecord } from "./migration/metadataRecord"
import {
  oweRegistrationBroadcast,
  registrationExecutor,
  registrationRebuildFront,
  type RegistrationBroadcastStores,
  type RegistrationPayloads,
  type RegistrationRebuildFront,
} from "./broadcasts/registrationExecutor"
import { readAllowanceUsage } from "./broadcasts/readAllowanceUsage"
import { rotationExecutor } from "./broadcasts/rotationBroadcastExecutor"
import { slotExecutor } from "./broadcasts/slotExecutor"
import { resolveTagForCommit } from "./contacts/registryResolution"
import { movedAccountCatchUp } from "./identity/movedAccountCatchUp"
import { fundDeposit, type FundDepositParams } from "./deposit/fundDeposit"
import { bridgeFills, listedBridgeSymbol } from "./deposit/bridgeChains"
import { bridgeFillDetectors, type FillDetectorConfig } from "./bridgeFillDetectors"
import { createSipaAddresses } from "./deposit/sipaAddresses"
import { sipaPipeline } from "./deposit/sipaTasks"
import { sessionShortLinks } from "./requests/shortLinks"
import { receiveCodeWork } from "./receive/receiveCodeTask"
import { walletCodeDeps } from "./receive/walletCodeDeps"
import { registrationOwed } from "./registration/openRegistration"
import { historicImports } from "./migration/historicActivityImport"
import { upgradeStatusStore } from "./migration/upgradeStatus"
import { upgradeLockReads } from "./migration/upgradeLock"
import { bell, bellRows, notificationSources } from "../notifications/notifications"
import { signedWithoutSchedule } from "../registration/registrationAsk"
import { claimPublishesAddress } from "./paylink/ticketContinuation"
import { TICKET_CLAIM_IO, ticketClaim } from "./paylink/ticketClaim"
import { claimVerdictNow } from "./claimVerdict"
import { registrationPricing, type RegistrationPricing } from "./registration/registrationPricing"
import { registrationRecovery } from "./registration/registrationRecovery"
import { owedRegistrationStore, type OwedRegistration } from "./registration/owedRegistration"
import {
  registrationDetection,
  registrationEntry,
  registrationHeal,
  registrationIdentity,
  registrationRederive,
  registrationRefunds,
} from "./registration/registrationTasks"
import { buildPageDetectionDeps } from "./registration/registrationFront"
import { runDetectionTick } from "./registration/registrationDetection"
import { movesPorts, shareRescanTokens } from "./savings/movesSession"
import { l2TokenService } from "../token/l2TokenService"
import { upgradePricing } from "./migration/upgradeRunAccount"
import { settleOldVersionWithdrawal } from "./withdraw/oldVersionWithdrawals"
import {
  rescanWithdrawals,
  withdrawalRescan,
  type RescanDeps,
  type WithdrawAuth,
} from "./withdraw/withdrawGateway"
import { withdrawReports } from "./withdraw/withdrawReports"
import { backupReports } from "./backupPasskey/backupReports"
import { walletOpenedReport } from "./identity/walletOpenedReport"
import { createContactsByL2 } from "./contacts/inboxPorts"
import type { PageChain, PageLoaders, PageReads, PageReadsConfig } from "./pageChain"
import { linkVoucherUses } from "./paylink/paylinkExit"
import { readLinkStatus, type LinkStatus, type LinkStatuses } from "./paylink/linkStatus"
import {
  voucherAvailable,
  type PaylinkPage,
  type PendingDepositsDevice,
} from "./paylink/sponsoredPaylink"
import { activityReads, contactActivity, feedBase, feedSources } from "./feedSources"
import type { CatchUpAuth, CatchUpDeps } from "./identity/movedAccountCatchUp"
import type { UpgradeLockPage } from "./migration/upgradeLock"
import type { ShownAddress } from "../sipa/depositTarget"
import type { OnboardingMock } from "./onboarding/signupFlow"

const NOTHING_WAITS: ReadonlyStore<ReadonlyMap<string, SipaProcessingState>> = memoryStore(
  new Map(),
).readonly
/** A visitor has no account to ride the rail. */
const UNREAD_RAIL: RailQuery = memoryStore({
  status: "pending",
  refreshing: false,
} as const).readonly
const NO_OLD_VERSION_WITHDRAWALS: ReadonlyStore<Loaded<OldVersionWithdrawal>> = memoryStore({
  records: [],
  hydrated: true,
}).readonly

const NO_HISTORY: ReadonlyStore<AccountHistory> = memoryStore<AccountHistory>({
  kind: "none",
}).readonly

const NO_RAILS: ReadonlyStore<ReadonlySet<MoveRail>> = memoryStore<ReadonlySet<MoveRail>>(
  new Set(),
).readonly

const NO_VAULT_SWAPS: ReadonlyStore<ReadonlyMap<string, readonly string[]>> = memoryStore<
  ReadonlyMap<string, readonly string[]>
>(new Map()).readonly

/** Whether the boot sync's move replay is in, or its wait ran out. */
const movesReplayed = (milestones: Milestones): ReadonlyStore<boolean> =>
  liveStore(milestones.reached("movesReplayed"), {
    whileSubscribed: (set) => {
      const unsubscribed = new AbortController()
      void milestones
        .after({ movesReplayed: true }, unsubscribed.signal)
        .then((over) => over && set(true))
      return () => unsubscribed.abort()
    },
  })

/** Settings → Account history: a visitor has no event. */
function accountHistory(
  session: SessionCore,
  watcher: PreviousAccountWatcher | null,
): ReadonlyStore<AccountHistory> {
  if (!session.backupRotations || !watcher) return NO_HISTORY
  return derived(
    [watcher.state, session.savedPreviousAccount.address, session.backupRotations.view] as const,
    (state, saved, rotations) => selectAccountHistory(state, saved, savedRotations(rotations)),
  )
}

/** What the feed, the bell and the contact lists read, and the watchers that write from them. */
function views(
  session: SessionCore & { page: Page } & SponsorParts,
  pricing: ReadonlyStore<UpgradePricing>,
  previousAccount: PreviousAccountWatcher | null,
) {
  const { db, transfers, paylinks, withdrawals, sipaDeposits, notifications, milestones } = session
  const processing = session.sipaProcessingObserver()?.states ?? NOTHING_WAITS
  const reads = activityReads(transfers, paylinks, session.operations)
  const requests = createRequests({
    db,
    // A request this device paid is paid by its send's operation.
    payments: derived(
      [mergedRows([reads.paying, reads.transfers]), sipaDeposits.view] as const,
      (rows, sipa) => ({
        rows: rows.records,
        deposits: sipa.records,
        loaded: rows.loaded && sipa.loaded,
        failed: rows.failed || sipa.failed,
      }),
    ),
    legacy: session.deps.database,
  })
  const base = feedBase(
    requests,
    withdrawals,
    sipaDeposits,
    session.bridgeIns,
    processing,
    paylinks,
    session.operations,
    session.moves,
    movesReplayed(milestones),
    {
      upgrades: session.rollup.upgrades,
      // A visitor's read would load the page-wide store under no account.
      oldVersionWithdrawals: session.deps.signIn
        ? session.rollup.oldVersionWithdrawals()
        : NO_OLD_VERSION_WITHDRAWALS,
    },
    rotationView(session),
    session.page.wallClock,
  )
  const rows = bellRows(transfers, paylinks, notifications, reads.open, session.page.now)
  // Settings and the bell read it.
  const history = accountHistory(session, previousAccount)
  const sources = notificationSources(
    base,
    rows,
    session.identity,
    milestones,
    session.registrations.view,
    session.operations,
    session.savedPreviousAccount.address,
    derived([history], previousMoveOf),
  )
  // Home: the window, with every pending row and request payment.
  const homeRows = mergedRows([transfers.view, reads.pending, reads.paying, reads.transfers])
  return {
    requests,
    shortLinks: sessionShortLinks(session, requests),
    reads,
    base,
    homeRows,
    feed: feedSources(base, homeRows),
    contactActivity: contactActivity(transfers, reads, requests, withdrawals, sipaDeposits),
    bell: bell(sources, pricing, notifications, session.page.wallClock),
    sources,
    accountHistory: history,
  }
}

/**
 * Every SIPA broadcast this wallet owes is proven one at a time, after the user's own transaction:
 * local proving is single-flight, so an attempt never starts under another proof.
 */
const broadcastGate = (
  proving: Prover,
  now: () => number,
): Required<Pick<SipaBroadcastsDeps<ObsidionWallet>, "runExclusive" | "busy" | "describe">> => ({
  // Checked in the same synchronous block that registers the proof, so a user flow raised during
  // the attempt's reads makes it wait instead of colliding with it.
  runExclusive: async (attempt) => {
    if (provingBusy(proving.state.get())) throw new BroadcastDeferred(now())
    let result!: Awaited<ReturnType<typeof attempt>>
    await proving.runBackground(async () => {
      result = await attempt()
    })
    return result
  },
  busy: () => provingBusy(proving.state.get()),
  describe: (job) =>
    job.kind === "pool"
      ? undefined
      : {
          flow: "deposit",
          summary: job.source.type === "rotation" ? "Backup passkey" : "Deposit address",
          background: true,
        },
})

/** The groups a front picks the Tasks it runs by: each Task belongs to one. */
export type TaskGroup =
  | "bridgeIn"
  | "sipa"
  | "fees"
  | "registration"
  | "reorg"
  | "operations"
  | "scan"
  | "withdrawals"
  | "savings"
  | "migration"
  | "linkSweep"
  | "ticketClaim"
  | "catchUp"
  | "previousAccount"
  | "provingMarks"
  | "reports"
  | "notifications"
  | "contacts"
  | "receive"

type Listed = readonly [TaskGroup, Task]

const tagged = (group: TaskGroup, tasks: readonly Task[]): Listed[] =>
  tasks.map((task) => [group, task] as const)

/** The device keys a session's Tasks read. */
interface FrontDevice extends PendingDepositsDevice {
  storageId: string | null
  msk: string | null
  credentialId?: string | null
  passkeyMap: string | null
}

/** What only a front's page holds, which a session's Tasks read beside front-core's `Page`. */
export interface FrontPage extends Pick<PageReads, "bridgeInProvider" | "bridgeInDeposits"> {
  auth: MigrationAuth &
    CatchUpAuth &
    WithdrawAuth &
    SponsorParts["auth"] &
    RegistrationSeedStores["auth"]
  device: ReadonlyStore<FrontDevice>
  sessionLock<T>(run: () => Promise<T>): Promise<T>
  signup: RegistrationBroadcastStores["signup"]
  claims: Claims
  tokenServices: TokenServices
  speedupEstimator: Service<WithdrawalSpeedupEstimator>
  /** A demo page's stand-in reads: the real read where one is missing. */
  loaders?: Partial<Pick<PageLoaders, "fasterOffer">>
  config: PageReadsConfig & FillDetectorConfig & { nodeEndpointDigest?: string }
  chain: PageChain
}

/** What a session's Tasks read of the front's page. */
export type SessionFrontPage = SessionCore["page"] &
  Page &
  UpgradeLockPage &
  RegistrationPage &
  FundingPage &
  PaylinkPage &
  FrontPage

/** The parts the front adds, typed as it declares them: the page's own, and what only it builds. */
type PageParts =
  | "auth"
  | "device"
  | "sessionLock"
  | "signup"
  | "pastUser"
  | "claims"
  | "onboardingMock"
  | "demoDepositAddress"
  | "contractAddresses"
  | "backupPasskeyDeps"

/**
 * The parts `sessionFront` builds whose `SessionParts` entry the hook that reads them declares, typed
 * by their own types so the builder holds them in a program without that hook.
 */
interface ReadParts extends RegistrationPricing {
  confirmTag: (record: Pick<PendingRegistrationRecord, "sipaAddress">) => Promise<void>
  registrationRecovery: RegistrationRecovery
  fundingTransfers: ReturnType<typeof fundingTransfers>
  railPending: RailQuery
  subscriptionChecks: ReturnType<typeof createSubscriptionChecks>
  sponsoredAllowance: SponsoredAllowance | null
  rotationDriver: RotationDriver
  fasterOffer: FasterOffer
  moveCommands: ReturnType<typeof openMoves> | null
  savingsLine: ReadonlyStore<SavingsLine>
}

/** The Tasks, named Tasks and parts `sessionFront` builds; the front adds its page's parts. */
export type SharedFrontWork = Omit<FrontWork, "parts"> & {
  parts: Omit<FrontWork["parts"], PageParts> & ReadParts
}

/** The session a moved account's catch-up runs in: the core over the page, with its auth, device and lock. */
export type FrontCatchUpSession = SessionCore &
  Pick<SessionCore["deps"], "namespace" | "database"> &
  Pick<SessionFrontPage, "auth" | "device" | "sessionLock"> & { page: SessionFrontPage }

/** What a front passes beside its page: what only it has, and the Task groups it runs. */
export interface FrontPorts {
  /**
   * The catch-up's sign-in, snapshot and reload, which read the front's session holder. The
   * `catchUp` group needs them.
   */
  catchUp?: Pick<CatchUpDeps<FrontCatchUpSession>, "signInDeps" | "applySnapshot" | "reload">
  /** The demo switch: a claim's verdict skips the upgrade lock while it is on; off when missing. */
  demo?: { active(): boolean }
  /** The groups whose Tasks the session runs; every group when missing. */
  run?: ReadonlySet<TaskGroup>
  /** The front's own Tasks, listed after the shared ones. */
  tasks?(core: SessionCore): readonly Task[]
  /**
   * Marks the day the wallet opened on this device; true the first time that day. The `reports`
   * group needs it.
   */
  markWalletOpened?: Parameters<typeof walletOpenedReport>[0]["markWalletOpened"]
}

/**
 * Builds a session's Tasks and parts over its core and `page`: `accountScan` builds the shared
 * scan and sweep, and `shared` holds the shared Tasks it lists and the refuel's owe.
 */
export function sessionFront(
  page: SessionFrontPage,
  front: FrontPorts,
  core: SessionCore,
  accountScan: (reads: AccountReads) => AccountScan,
  { fees, operations: operationTasks }: SharedWork,
): SharedFrontWork {
  const { deps, db, transfers, withdrawals, sipaDeposits, notifications, milestones } = core
  const { namespace, wallet, contractService, signIn } = deps
  const { account, token, wake, contacts, balanceStore } = core
  const { askRules, admissionRules } = page.platform.registrationAsks
  const runs = (group: TaskGroup) => !front.run || front.run.has(group)
  const { catchUp, markWalletOpened } = front
  if (!catchUp && runs("catchUp"))
    throw new WalletError("config.invalid", "the catchUp group runs without the catchUp port")
  if (!markWalletOpened && runs("reports"))
    throw new WalletError(
      "config.invalid",
      "the reports group runs without the markWalletOpened port",
    )
  /** The core with the page's auth, device and lock, and its sponsored flows' checks and refuels. */
  const session = {
    ...core,
    page,
    auth: page.auth,
    device: page.device,
    sessionLock: page.sessionLock,
    subscriptionChecks: createSubscriptionChecks(page.query),
    oweFpcRefuel: fees.oweFpcRefuel,
  }
  const stops: Array<() => void> = []
  /** A rotated wallet's previous account, which Settings → Account history checks and moves from. */
  const previousAccount = signIn
    ? new PreviousAccountWatcher({
        session,
        saved: session.savedPreviousAccount,
        /** Built below, over the account's work. */
        get pipeline() {
          return pipeline
        },
        savingsValue: async (token, shares) => {
          const { holdings } = await page.chain.holdings.read()
          const holding = holdings.find((h) => h.held.l2Token.toLowerCase() === token.toLowerCase())
          return holding && holdingUsd(shares, await page.chain.holdingPrice(holding).read())
        },
      })
    : null
  const registrationPayloads: RegistrationPayloads = new Map()
  /** This page sends the address's broadcast itself: the task leaves it until released. */
  const holdBroadcast = (address: string): (() => void) => {
    const release = broadcasts.hold(address)
    return () => {
      release()
      void wake(broadcasts.task)
    }
  }
  const opened = memoryStore<ReturnType<typeof views> | undefined>(undefined)
  const runPricing = upgradePricing(page)
  const open = () => {
    const built = opened.get() ?? views(session, runPricing, previousAccount)
    opened.set(built)
    return built
  }
  const signedIn = signIn ? open() : undefined
  const metadataRecordState =
    account &&
    metadataRecordStates(page.query, account, (own) =>
      webAccountRecordState({ auth: page.auth, page }, own),
    )

  /** The views' notification sources: undefined until the views open, a visitor's on first read. */
  const sources = liveStore<NotificationSources | undefined>(undefined, {
    whileSubscribed: (set) => {
      let off: (() => void) | undefined
      const follow = () => {
        const built = opened.get()
        if (!built || off) return
        const put = () => set(built.sources.get())
        off = built.sources.subscribe(put)
        put()
      }
      const offOpened = opened.subscribe(follow)
      follow()
      return () => {
        offOpened()
        off?.()
      }
    },
  })
  /** They write from the session's own stores, so they run with no wallet. */
  const writers: Listed[] = [
    ...tagged("provingMarks", [operationTasks.provingMarks]),
    ...tagged("reports", [
      withdrawReports({
        page,
        withdrawals,
        funnel: session.withdrawFunnel,
        claims: session.owedClaims,
        telemetry: page.platform.telemetry,
      }),
      ...(session.backupRotations && session.backupFunnel
        ? [
            backupReports({
              rotations: session.backupRotations,
              funnel: session.backupFunnel,
              telemetry: page.platform.telemetry,
            }),
          ]
        : []),
    ]),
    ...tagged("notifications", [
      notificationStamps(sources, page.wallClock, notifications, page.now),
      claimReversalReports(sources, notifications, page.now),
      backupAddEndingReports(sources, notifications),
    ]),
    ...tagged(
      "contacts",
      signedIn && contacts
        ? [
            // The payer of each paid request becomes a full contact.
            payerApprovals({
              requests: signedIn.requests,
              rows: derived([signedIn.reads.paying], (rows) => rows.records),
              approve: (address) => contacts.approveAutoAdded(address),
            }),
            ensContactNames(contacts, page.chain.ensName),
          ]
        : [],
    ),
  ]
  /** An account's chain sync, its Savings and the background work over them. */
  const accountWork = (
    signIn: SignInDeps,
    account: AccountService,
    token: Service<TokenService>,
    contacts: Contacts,
    balanceStore: BalanceStore,
  ) => {
    const owner = {
      ...session,
      auth: page.auth,
      database: deps.database,
      device: page.device,
      namespace,
      claims: page.claims,
      signup: page.signup,
      registrationPayloads,
      holdBroadcast,
    }
    const claim = ticketClaim(
      { wallet, account, tokenService: token, teeSigner: session.teeSigner, contractService },
      { ...owner, registrationFront: registrationRebuildFront(page, owner) },
      {
        ...TICKET_CLAIM_IO,
        open: async (own, address) => {
          const record = metadataRecordState?.().get()
          const named = record?.status === "ready" ? record.value : undefined
          return (
            (await claimVerdictNow(
              { page, rotationMarks: own.rotationMarks },
              address,
              own.backupRotations,
              front.demo?.active() ?? false,
              named,
            )) === "open"
          )
        },
      },
    )
    const { scan, paylinks } = accountScan({
      account,
      token,
      balanceStore,
      resolveTag: (tag) => resolveTagForCommit(page, tag),
      contactsByL2: () => createContactsByL2(contacts),
      transactions: () =>
        mergedRows([transfers.view, open().reads.pending, open().reads.transfers]),
      endpointScope: () => page.config.nodeEndpointDigest,
      secretKey: () => page.auth.getSecretKey(),
      linkFor: (params) => `${page.platform.links.origin}/link#${encodePaylinkInline(params)}`,
    })
    const sighted = memoryStore(false)
    const ports = movesPorts({
      ...session,
      auth: page.auth,
      account,
      token,
      balances: balanceStore.view,
      sighted: sighted.readonly,
    })
    const movesDeps = { db, moves: session.moves, withdrawals, now: page.now, ports }
    const moves = openMoves(movesDeps)
    const settle = settleMoves({ ...movesDeps, refreshBalance: () => scan.refreshBalance() })
    const holding = savingsLine(session, account, balanceStore)
    const bound = boundRails(ports)
    const rails = {
      recoverable: derived([bound], recoverableRails),
      runnable: derived([bound], runnableRails),
      vaultSwaps: derived([bound], vaultSwapTargets),
    }
    const rescanDeps: RescanDeps = {
      store: withdrawals,
      deployment: () => page.chain.oxideTuple.read(),
      l1Symbol: (token) => tokenMetadata(page, token).then((m) => m.symbol),
      wake: () => void wake(session.withdrawalTracker),
      readExecutor: page.chain.withdrawalExecutorAt,
      chain: page.chain,
      chainName: (chainId) =>
        page.config.features.across?.chains.find((c) => c.chainId === chainId)?.name,
    }
    const rescan = rescanWithdrawals({ ...rescanDeps, onSighted: () => sighted.set(true) })
    // Move burns stay out: their deposits were paid to the previous account, so nothing here can
    // claim them. `deployed` is read before each scan.
    let deployed: readonly Holding[] = []
    const previousRescan = rescanWithdrawals({
      ...rescanDeps,
      keep: (burn) => !isMoveBurn(burn, deployed),
      strict: true,
    })
    const replay = replayMoves({ ...movesDeps, milestones, settle })
    const tasks: Listed[] = [
      ...tagged("scan", [scan.task]),
      ...tagged("withdrawals", [
        withdrawalRescan({ wallet, account, token }, rescan, (account) =>
          shareRescanTokens(page, account),
        ),
      ]),
      ...tagged("savings", [
        savingsLookup({
          wallet,
          account,
          scan,
          lookup: async (_wallet, account) => {
            const { holdings } = await page.chain.holdings.read()
            const tokens = new Map(holdings.map((h) => [h.held.l2Token.toLowerCase(), h.held]))
            return [...tokens.values()].map((held) => async () => ({
              tokenService: await l2TokenService(page, account, held.l2Token),
            }))
          },
        }),
        settle,
        replay,
      ]),
      ...tagged("withdrawals", [
        oldVersionWithdrawalTask({
          wallet,
          records: session.rollup.oldVersionWithdrawals(),
          settle: (id, wallet) =>
            settleOldVersionWithdrawal(page, refundedMoves(session), id, (hash) =>
              broadcastState(wallet, hash),
            ),
        }),
      ]),
      ...tagged(
        "migration",
        historicImports(
          wallet,
          { storageId: signIn.storageId, contacts },
          { ...session, namespace },
        ),
      ),
      ...tagged("linkSweep", [paylinks.task]),
      ...tagged("ticketClaim", [claim]),
      ...tagged(
        "catchUp",
        catchUp
          ? [
              movedAccountCatchUp<FrontCatchUpSession>(
                {
                  session: { ...session, database: deps.database, namespace },
                  wallet,
                  account,
                  contractService,
                },
                {
                  savedRotations: (session) => savedRotations(rotationView(session).get()),
                  stillCommitted: (session) => page.platform.session.stillCommitted(session),
                  saveIdentity: (at, identity, stage, stillOwns) =>
                    page.platform.session.saveIdentity(at, identity, stage, stillOwns),
                  ...catchUp,
                },
              ),
            ]
          : [],
      ),
      ...tagged(
        "migration",
        metadataRecordState
          ? [oldVersionsByRecord({ account, record: metadataRecordState, milestones })]
          : [],
      ),
      ...tagged(
        "reports",
        markWalletOpened
          ? [
              walletOpenedReport({
                account,
                database: deps.database,
                now: page.now,
                telemetry: page.platform.telemetry,
                markWalletOpened,
              }),
            ]
          : [],
      ),
    ]
    if (previousAccount) {
      tasks.push(
        ...tagged("previousAccount", [
          previousAccountFind({ wallet, account, find: (ready) => previousAccount.locate(ready) }),
          previousAccountHistory({
            wallet,
            account,
            read: (ready) => previousAccount.readHistory(ready),
          }),
          previousAccountScan({
            now: page.now,
            wallet,
            account,
            token,
            contractService,
            previousAccount: (ready) => previousAccount.registeredAddress(ready),
            tag: () => session.identity.get().value?.handle,
            endpointScope: () => page.config.nodeEndpointDigest,
            scanner: ({ wallet, token, contractService }, address) =>
              new TransferEventScanner({
                source: createTransferEventSource({
                  wallet,
                  tokenAddress: token.metadata.address,
                  accountAddress: address,
                  contractService,
                }),
                db,
                transactionStore: transfers,
                tags: createTagForwardResolver((tag) => resolveTagForCommit(page, tag)),
                contacts: createContactsByL2(contacts),
                token: token.metadata,
                // Its rows land live: the account's own scan holds the activity skeleton.
                catchUp: createCatchUp(),
              }),
            links: async ({ wallet, account, token, contractService }, address, signal) => {
              const masterSecret = await page.auth.getSecretKey()
              if (!masterSecret) return false
              const { complete } = await rebuildPaylinks({
                source: createTransferEventSource({
                  wallet,
                  tokenAddress: token.metadata.address,
                  accountAddress: address,
                  contractService,
                }),
                accountAddress: address,
                masterSecret,
                networkId: wallet.networkId,
                endpointScope: page.config.nodeEndpointDigest,
                signal,
                paylinkService: new PaylinkService(wallet, account, token, contractService),
                linkFor: (params) =>
                  `${page.platform.links.origin}/link#${encodePaylinkInline(params)}`,
                store: transfers,
                links: session.paylinks,
                db,
                token: token.metadata,
              })
              return complete
            },
            burns: async ({ wallet, token }, address) => {
              deployed = (await page.chain.holdings.read()).holdings
              return previousRescan(wallet, address, [{ tokenService: token }])
            },
          }),
        ]),
      )
    }
    return { scan, ports, rails, moves, settle, holding, claim, tasks }
  }
  const work =
    signIn && account && token && contacts && balanceStore
      ? accountWork(signIn, account, token, contacts, balanceStore)
      : null
  const sipaKeys = account
    ? openSipaKeys(page, wallet, account, () => page.auth.getSecretKey())
    : null
  const sipaDiscovery = openSipaDiscovery(page, wallet, session.contractService)
  // The account's sponsored allowance, read over its services once they are up.
  const sponsorOn =
    account &&
    ((signal?: AbortSignal): Promise<Parameters<typeof readAllowanceUsage>[0]> =>
      sponsorDeps({ ...session, sipaDiscovery }, signal))
  const allowance: SponsoredAllowance | null =
    sponsorOn &&
    sponsoredAllowance(
      page.query,
      async (signal) => readSponsoredAllowance(await sponsorOn(signal)),
      async (read, signal) => readAllowanceUsage(await sponsorOn(signal), read),
    )
  const deployments = resolverDeployments(page.query, page)
  const wakeBroadcasts = () => void wake(broadcasts.task)
  const pipeline =
    work && account && token && sipaKeys
      ? sipaPipeline({
          store: sipaDeposits,
          registrations: session.registrations,
          db,
          wallet,
          keys: sipaKeys,
          discovery: sipaDiscovery,
          deployments,
          account,
          token,
          milestones,
          visible: deps.visible,
          catchUp: deps.catchUp,
          custody: deps.custody(session.registrations.view, sipaDeposits.view, withdrawals.list),
          upgrades: session.rollup.upgrades,
          refreshBalance: () => work.scan.refreshBalance(),
          wakeBroadcasts,
          page: page,
        })
      : null
  if (previousAccount) stops.push(() => previousAccount.stop())
  const railPending: RailQuery = account
    ? sponsoredRail({ wallet, account, contractService }, session)
    : UNREAD_RAIL
  const sipaAddresses =
    sipaKeys &&
    createSipaAddresses({
      page: page,
      store: sipaDeposits,
      wallet,
      keys: sipaKeys,
      discovery: sipaDiscovery,
      identity: session.identity,
      railPending,
      wakeBroadcasts,
      wake,
    })
  const { receiveVisits, receiveCodes } = core
  /**
   * Whom Receive's code is for: none before the name is active. The registrations load after the
   * Session's tasks start, and the owed read waits for them.
   */
  const receiveOwner = derived(
    [session.identity, page.networkId, session.registrations.view, registrationOwed(session)],
    ({ value: identity }, networkId, { loaded, failed }, owed) =>
      !identity?.handle || !networkId || !(loaded || failed) || owed
        ? null
        : { tag: identity.handle, networkId, requester: identity.address },
    (a, b) => a?.tag === b?.tag && a?.networkId === b?.networkId && a?.requester === b?.requester,
  )
  /** Receive's code, minted for the account's name once it is active. */
  const receive =
    signedIn && receiveVisits && token
      ? receiveCodeWork({
          visits: receiveVisits,
          needs: { contracts: contractService, token },
          deps() {
            const owner = receiveOwner.get()
            if (!owner) return null
            return walletCodeDeps(
              {
                sipaDeposits,
                receiveCodes,
                token,
                network: page.config.network,
                sipaAddresses,
                requests: signedIn.requests,
                page,
              },
              owner,
            )
          },
          now: page.now,
        })
      : null
  const registrationBroadcasts = {
    registrationPayloads,
    sipaDeposits,
    nameClaims: session.nameClaims,
    registrations: session.registrations,
    accountRecord: session.accountRecord,
    namespace,
    database: deps.database,
    device: page.device,
    identity: session.identity,
    auth: session.auth,
    signup: page.signup,
    page,
    subscriptionChecks: session.subscriptionChecks,
    oweFpcRefuel: session.oweFpcRefuel,
  }
  const registrationFront = registrationRebuildFront(page, registrationBroadcasts)
  const registrationReads = keyedService("registrationReads", { retry: "manual" }, () =>
    buildPageDetectionDeps(page, registrationBroadcasts),
  )
  const detection = registrationDetection(
    session.registrations,
    registrationReads,
    page.now,
    runDetectionTick,
  )
  const entering = registrationIdentity(admissionRules, {
    registrations: session.registrations,
    sipaDeposits,
    identity: session.identity,
    signedIn: () => {
      const { storageId, msk } = page.device.get()
      return storageId === namespace.id && msk !== null
    },
    save: (identity) => page.platform.session.saveIdentity(page, identity, STAGE_NOTHING),
    now: page.now,
  })
  const recovery = registrationRecovery(askRules, registrationBroadcasts)
  const refunds = registrationRefunds({ ...registrationBroadcasts, recovery })
  // A visitor's claim prices its link's split too.
  const pricing = registrationPricing(
    page.query,
    chainPricing(() => page),
    askRules,
  )
  const funding = fundingTransfers(
    page.query,
    chainFunding(() => page),
    sipaDeposits,
  )
  /** The user keeps the tag: the write that confirms it owes the address's broadcast. */
  const confirmTag = async (record: Pick<PendingRegistrationRecord, "sipaAddress">) => {
    await session.registrations.confirmTag(record.sipaAddress)
    wakeBroadcasts()
  }
  const entry = registrationEntry(admissionRules, {
    ...pricing,
    registrations: session.registrations,
    sipaDeposits,
    withdrawals,
    registrationRecovery: recovery,
    linkFunds: (record) => claimPublishesAddress(page.platform.storage.tabStash, record),
    confirmTag,
    now: page.now,
  })
  const gate = broadcastGate(page.prover, page.now)
  const broadcasts = sipaBroadcasts<ObsidionWallet>({
    ...gate,
    executors: (wallet) => ({
      rotation: rotationExecutor(wallet, session),
      slot: slotExecutor(wallet, { ...session, sipaKeys, sipaDiscovery }),
      registration: registrationExecutor(
        wallet,
        registrationFront,
        registrationBroadcasts,
        contractService,
      ),
    }),
    wallet,
    db,
    store: sipaDeposits,
    operations: session.operations,
    txState: broadcastState,
    now: page.now,
  })
  const { operations } = session
  const { config } = page
  const { originChain: origin } = page.chain
  const bridgeProvider = valueOf(page.bridgeInProvider) ?? undefined
  const acrossDeposits = valueOf(page.bridgeInDeposits) ?? undefined
  const bridgeIns = {
    tracker: bridgeInTracker({
      store: session.bridgeIns,
      provider: () => bridgeProvider,
      origin,
      now: page.now,
    }),
    rebuild: bridgeInRebuild({
      db,
      deposits: sipaDeposits,
      bridgeIns: session.bridgeIns,
      fills: bridgeFills(page, bridgeFillDetectors(config)),
      provider: (bridge) => ({ across: acrossDeposits }[bridge]),
      origin,
      listsChain: (chainId) => !!config.features.across?.chains.some((c) => c.chainId === chainId),
      listedSymbol: (chainId, token) => listedBridgeSymbol(config, chainId, token),
      landingDecimals: async (token) => (await tokenMetadata(page, token)).decimals,
      now: page.now,
    }),
  }
  const tasks: Listed[] = [
    ...tagged("bridgeIn", [bridgeIns.tracker, bridgeIns.rebuild]),
    // They need the page's wallet: demo mode has none, so they never run.
    ...tagged("sipa", [broadcasts.task]),
    ...tagged("fees", [fees.refuels]),
    ...tagged("registration", [
      detection,
      entering,
      refunds,
      entry,
      ...(account
        ? [
            registrationRederive({ wallet }, registrationBroadcasts, (...args) =>
              registrationCandidates(...args).then((c) => seedRegistrationCandidates(c)),
            ),
            registrationHeal({ wallet }, registrationBroadcasts, healRegistrationDeposits),
          ]
        : []),
    ]),
    ...tagged("sipa", [
      ...(pipeline ? [pipeline.check, pipeline.scan, pipeline.claim] : []),
      ...(sipaAddresses ? [sipaAddresses.pool] : []),
    ]),
    ...tagged("receive", receive ? [receive.task] : []),
    ...tagged("reorg", [
      reorg({
        wallet,
        transfers,
        withdrawals,
        operations,
        tracker: session.withdrawalTracker,
        onOutcome: (outcome) =>
          void bestEffort("unknown", recordReorgOutcome(notifications, outcome, page.now)),
      }),
    ]),
    ...tagged("operations", [operationTasks.settle, operationTasks.interruptedSweep]),
    ...(work?.tasks ?? []),
  ]
  const fasterOffer = fasterOffers(
    page.query,
    page.loaders?.fasterOffer ??
      ((signal) => loadFasterWithdrawal(session.burnDurations, page, signal)),
    page.now,
  )
  const backupAddRelease = backupAddReleases(page.query, session.burnDurations, () => page)
  const keys = accountKeys(page.query, {
    page: page,
    auth: page.auth,
    device: page.device,
    wallet,
    contractService,
  })
  stops.push(readKeysOnDone(keys, rotationView(session), session.identity))
  return {
    tasks: [
      ...[...tasks, ...writers].filter(([group]) => runs(group)).map(([, task]) => task),
      ...(front.tasks?.(core) ?? []),
    ],
    named: {
      bridgeInTracker: bridgeIns.tracker,
      bridgeInRebuild: bridgeIns.rebuild,
      sipaBroadcasts: broadcasts.task,
      sipaCheck: pipeline?.check ?? null,
      sipaScan: pipeline?.scan ?? null,
      sipaClaim: pipeline?.claim ?? null,
      registrationDetection: detection,
      registrationIdentity: entering,
      registrationRefunds: refunds,
      settleMoves: work?.settle ?? null,
    },
    /** Called once the session's runtime runs these tasks. */
    started() {
      // Another account, network or name, or the name turning active, opens Receive's code again.
      if (receive && runs("receive"))
        stops.push(receiveOwner.subscribe(() => void wake(receive.task)))
      if (runs("sipa"))
        stops.push(page.prover.state.subscribe(() => gate.busy() || void wake(broadcasts.task)))
      // The ticket claim waits on this page's own state as well as the chain's: the signup's registration and burn
      // records, the upgrade check its verdict reads, and the user's flows and the background proofs it yields to.
      // It runs as soon as any changes, not on its next pass.
      const claim = runs("ticketClaim") ? work?.claim : undefined
      if (claim) {
        const wakeClaim = () => void wake(claim)
        stops.push(
          page.prover.state.subscribe(wakeClaim),
          withdrawals.list.subscribe(wakeClaim),
          page.claims.state.subscribe(wakeClaim),
          session.registrations.view.subscribe(wakeClaim),
          upgradeStatusStore.subscribe(wakeClaim),
          ...upgradeLockReads.map((store) => store.subscribe(wakeClaim)),
          session.rotationMarks.view.subscribe(wakeClaim),
        )
      }
    },
    parts: {
      holdBroadcast,
      registrationFront,
      /**
       * Owing is a ledger write; the ledger proves it once the wallet is up. A ticket's claim on
       * this tab publishes the address itself, so it only keeps the fresh payload for that claim.
       */
      oweRegistrationBroadcast: (async (record, owed) => {
        if (!claimPublishesAddress(page.platform.storage.tabStash, record))
          return oweRegistrationBroadcast(registrationBroadcasts, wakeBroadcasts, record, owed)
        if (owed?.payload) registrationPayloads.set(record.sipaAddress.toLowerCase(), owed.payload)
      }) satisfies NonNullable<OxideResumeDeps["oweBroadcast"]>,
      registrationPayloads,
      confirmTag,
      registrationRecovery: recovery,
      ...pricing,
      registrationAsk: registrationAsk({
        registrations: session.registrations,
        identity: session.identity,
        sipaDeposits,
        wallClock: page.wallClock,
        registrationSchedule: pricing.registrationSchedule,
        readsSchedule: signedWithoutSchedule,
        railWatch: pipeline?.observedAt ?? memoryStore(undefined).readonly,
      }),
      /** The open registration while it owes its deposit, at the **Page**'s wall clock. */
      owedRegistration: owedRegistrationStore({
        registrations: session.registrations,
        identity: session.identity,
        sipaDeposits,
        withdrawals,
        registrationRecovery: recovery,
        page,
      }),
      /** Who funded each registration address, read while a view subscribes. */
      fundingTransfers: funding,
      /** Why the account cannot ride the sponsored rail yet; undefined until the first read. */
      railPending,
      /** The passkeys installed on the account, read while the Passkeys sheet shows. */
      accountKeys: keys,
      /** A backup add's one-key account balances, read while Home counts them. */
      oneKeyBalances: oneKeyBalances(page.query, (account, signal) =>
        readOneKeyAccount({ wallet, contractService, chain: page.chain }, account, signal),
      ),
      /** How the account's L1 metadata record names it; null for a visitor. */
      metadataRecordState,
      /** The account's SIPA keys; null for a visitor. */
      sipaKeys,
      /** The PXE's SIPA discovery setup, built once something asks for it. */
      sipaDiscovery,
      /** The account's own deposit addresses; null for a visitor. */
      sipaAddresses,
      /** The SIPA pipeline's watch and last read, and its passes over a previous account. */
      sipaPipeline: pipeline,
      /** Receive's code: its visits, Task and writes; null for a visitor. */
      receiveCode: receive,
      /** Sends `params` from the connected L1 wallet and stamps the transfer on its deposit. */
      fundDeposit(params: FundDepositParams) {
        const { config } = page
        return fundDeposit(params, {
          deposits: sipaDeposits,
          wakeBroadcasts,
          tuple: () => page.chain.oxideTuple.read(),
          config,
          publicClient: l1PublicClient(config),
          pace: page.pace,
          tokenMetadata: (token) => tokenMetadata(page, token),
          displayFacts: (token) => loadDepositDisplayFacts(page, token),
          balance: (account, token) => readL1DepositTokenBalance(account, token, page),
          l1Clients: (chainId, from) => page.platform.l1Wallet.clients(chainId, from),
          desktop: page.platform.l1,
        })
      },
      /** The faster withdrawal's tip. */
      fasterOffer,
      /** When a backup add's funding is released, by its landing. */
      backupAddRelease,
      /** The session's driver of its saved rotations, which `BackupRotationMount` starts. */
      rotationDriver: new RotationDriver(),
      /** A rotated wallet's previous account; null for a visitor. */
      previousAccount,
      /** The moves' commands; null for a visitor. */
      moveCommands: work?.moves ?? null,
      /** What a move costs and lands; null for a visitor. */
      moveQuote: work ? moveQuotes(page.query, work.ports) : null,
      /** What a swap between two holdings costs and lands; null for a visitor. */
      vaultSwapQuote: work ? vaultSwapQuotes(page.query, work.ports) : null,
      /** Each link's status, read again while a page follows it. */
      linkStatus: linkStatuses<LinkStatus>(page.query, (fragment, held, signal) =>
        readLinkStatus(session, fragment, held, signal),
      ),
      /** The voucher uses each link's escrow still holds, read afresh for each screen that opens. */
      linkVouchers: linkVouchers(page.query, (fragment, token) =>
        linkVoucherUses(session, fragment, token),
      ),
      /** Whether a link created now can carry a voucher, read afresh for each screen that opens. */
      voucherAvailable: newLinkVouchers(page.query, () => voucherAvailable({ session })),
      /** The holdings each holding can swap into. */
      vaultSwapTargets: work?.rails.vaultSwaps ?? NO_VAULT_SWAPS,
      /** The rails whose moves the account can recover itself. */
      recoverableRails: work?.rails.recoverable ?? NO_RAILS,
      /** The rails whose stalled moves the account can run itself. */
      runnableRails: work?.rails.runnable ?? NO_RAILS,
      /** The Savings line and its figures; a visitor holds none. */
      savingsLine: work?.holding ?? NO_SAVINGS,
      /** What values an upgrade run: the tokens it credits and the Savings share price. */
      upgradePricing: runPricing,
      /** The account's sponsored-transaction allowance; null for a visitor. */
      sponsoredAllowance: allowance,
      subscriptionChecks: session.subscriptionChecks,
      get requests() {
        return open().requests
      },
      /** Each request's short link and its one announce. */
      get shortLinks() {
        return open().shortLinks
      },
      /** What every activity feed reads beside its rows. */
      get feedBase() {
        return open().base
      },
      /** Home's reads beside its window. */
      get reads() {
        return open().reads
      },
      /** Home's rows. */
      get homeRows() {
        return open().homeRows
      },
      /** Home's feed: the newest rows. */
      get feed() {
        return open().feed
      },
      get contactActivity() {
        return open().contactActivity
      },
      get bell() {
        return open().bell
      },
      /** Settings → Account history. */
      get accountHistory() {
        return open().accountHistory
      },
    },
    close() {
      for (const stop of stops) stop()
      work?.ports.close()
      work?.moves.close()
      sipaKeys?.close()
      registrationReads.close()
      sipaDiscovery.close()
    },
  }
}

declare module "@obsidion/front-core/headless" {
  interface SessionParts {
    requests: Requests
    linkStatus: LinkStatuses
    linkVouchers: ReturnType<typeof linkVouchers>
    voucherAvailable: ReturnType<typeof newLinkVouchers>
    demoDepositAddress: ((tag: string) => ShownAddress) | undefined
    onboardingMock: (() => OnboardingMock | null) | undefined
    registrationPayloads: RegistrationPayloads
    oweRegistrationBroadcast: NonNullable<OxideResumeDeps["oweBroadcast"]>
    holdBroadcast: (address: string) => () => void
    registrationFront: RegistrationRebuildFront
    moveQuote: ReturnType<typeof moveQuotes> | null
    vaultSwapQuote: ReturnType<typeof vaultSwapQuotes> | null
    vaultSwapTargets: ReadonlyStore<ReadonlyMap<string, readonly string[]>>
    recoverableRails: ReadonlyStore<ReadonlySet<MoveRail>>
    runnableRails: ReadonlyStore<ReadonlySet<MoveRail>>
    owedRegistration: ReadonlyStore<OwedRegistration | null>
    previousAccount: PreviousAccountWatcher | null
  }
  interface SessionTasks {
    sipaBroadcasts: Task
    settleMoves: Task | null
    registrationIdentity: Task
    registrationRefunds: Task
  }
  interface SessionTasks {
    bridgeInTracker: Task
    bridgeInRebuild: Task
    sipaCheck: Task | null
    sipaScan: Task | null
    sipaClaim: Task | null
  }
}
