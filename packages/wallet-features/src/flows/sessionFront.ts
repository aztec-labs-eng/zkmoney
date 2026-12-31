/**
 * A front's part of a session: the Tasks and parts of each domain over the session's core, which
 * `sessionTasks` joins to the shared ones. A front passes its page and what only it has, picks the
 * Task groups it runs, and adds the parts it types itself.
 */
import { WalletError } from "@obsidion/core/errors"
import {
  broadcastDeferral,
  transferEvents,
  bridgeInRebuild,
  oneKeyBalances,
  bridgeInTracker,
  createCatchUp,
  createRequests,
  selectContactDirectory,
  createTagForwardResolver,
  createXmtpCatchUp,
  backupAddEndingReports,
  claimReversalReports,
  reorgReports,
  REORGED,
  derived,
  ensContactNames,
  linkStatuses,
  linkVouchers,
  liveStore,
  memoryStore,
  UNREAD,
  mergedRows,
  newLinkVouchers,
  notificationStamps,
  oldVersionWithdrawalTask,
  incomingRequestTrim,
  payerApprovals,
  sentRecipientApprovals,
  previousAccountFind,
  previousAccountHistory,
  previousAccountScan,
  provingBusy,
  rebuildPaylinks,
  moveQuotes,
  vaultSwapQuotes,
  vaultSwapTargets,
  openMoves,
  boundRails,
  replayMoves,
  settleMoves,
  sponsoredAllowance,
  readSponsoredAllowance,
  sponsorDeps,
  reorg,
  savingsLookup,
  sipaBroadcasts,
  type BalanceStore,
  type ContactDirectory,
  type Contacts,
  type Loaded,
  type AccountService,
  type NotificationSources,
  type OldVersionWithdrawal,
  type OxideResumeDeps,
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
  type SavingsLine,
  type UpgradePricing,
  valueOf,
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
  broadcastState,
  fasterOffers,
  loadFasterWithdrawal,
  releaseDeploymentOf,
  releaseRequests,
  rotationView,
  savedRotations,
  l1PublicClient,
  NO_INVEST,
  NO_SAVINGS,
  investLine,
  savingsLine,
  type InvestLine,
  type Page,
  type QueryEntry,
  type Session,
  type SessionCore,
  type Claims,
  type FundingPage,
  type RegistrationPage,
  type RegistrationSeedStores,
  type TokenServices,
  type WithdrawalSpeedupEstimator,
} from "@obsidion/front-core/headless"
import {
  PaylinkService,
  RAIL_REGISTERED,
  createTransferEventSource,
  encodePaylinkInline,
  loadClaimFpcRail,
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
import { readOneKeyAccount, sharesUsd } from "./backupPasskey/backupMoveTokens"
import { backupChainReads } from "./backupPasskey/backupPasskeyFacts"
import { PreviousAccountWatcher } from "./backupPasskey/previousAccountWatcher"
import { webAccountRecordState, type MigrationAuth } from "./migration/createWebMetadataMigration"
import { metadataRecordStates, oldVersionsByRecord } from "./migration/metadataRecord"
import {
  registrationRebuildFront,
  type RegistrationBroadcastStores,
  type RegistrationPayloads,
  type RegistrationRebuildFront,
} from "./broadcasts/registrationExecutor"
import { broadcastOperation } from "./broadcasts/broadcastOperation"
import { readAllowanceUsage } from "./broadcasts/readAllowanceUsage"
import { rotationExecutor } from "./broadcasts/rotationBroadcastExecutor"
import { slotExecutor } from "./broadcasts/slotExecutor"
import { resolveTagForCommit, verifyTag } from "./contacts/registryResolution"
import { movedAccountCatchUp } from "./identity/movedAccountCatchUp"
import { l1HistoryContacts } from "./contacts/l1HistoryContacts"
import { fundDeposit, type FundDepositParams } from "./deposit/fundDeposit"
import { bridgeFills, listedBridgeSymbol } from "./deposit/bridgeChains"
import { bridgeFillDetectors, type FillDetectorConfig } from "./bridgeFillDetectors"
import { createSipaAddresses } from "./deposit/sipaAddresses"
import { payDetailsPublish, payDetailsRebuild } from "./payDetails/payDetails"
import { splitTasks } from "./splits/splits"
import { sipaPipeline } from "./deposit/sipaTasks"
import { sessionShortLinks } from "./requests/shortLinks"
import { receiveCodeWork } from "./receive/receiveCodeTask"
import { backupRotationWork } from "./backupPasskey/backupRotationTask"
import { receiveOwner, walletCodeDeps } from "./receive/walletCodeDeps"
import { historicImports } from "./migration/historicActivityImport"
import { upgradeStatusStore } from "./migration/upgradeStatus"
import { upgradeLockReads } from "./migration/upgradeLock"
import { bell, bellRows, notificationSources } from "../notifications/notifications"
import { TICKET_CLAIM_IO, ticketClaim } from "./paylink/ticketClaim"
import { fundingOffers } from "./paylink/fundingOffer"
import { claimVerdictNow } from "./claimVerdict"
import type { OwedRegistration } from "./registration/owedRegistration"
import { registrationWork, type RegistrationParts } from "./registrationWork"
import { movesPorts } from "./savings/movesSession"
import { movePrices, type MovePrices } from "./savings/movePrice"
import { investRescanTokens, investWithdrawQuotes } from "./withdraw/investWithdrawFlow"
import { l2TokenService } from "../token/l2TokenService"
import { upgradePricing } from "./migration/upgradeRunAccount"
import { settleOldVersionWithdrawal } from "./withdraw/oldVersionWithdrawals"
import { planReleaseRequests, recoveredFinalizationData } from "./withdraw/releaseRequester"
import { bugReportChecks, type FixedBugReports } from "./settings/bugReportChecks"
import {
  rescanWithdrawals,
  withdrawalRescan,
  type RescanDeps,
  type WithdrawAuth,
} from "./withdraw/withdrawGateway"
import { withdrawReports } from "./withdraw/withdrawReports"
import { executorReleases } from "./withdraw/swapRecovery"
import { moveReports } from "./savings/moveReports"
import { backupReports } from "./backupPasskey/backupReports"
import { walletOpenedReport } from "./identity/walletOpenedReport"
import { createContactsByL2 } from "./contacts/inboxPorts"
import { openMessaging, type MessagingPort } from "./contacts/inbox"
import type { PageChain, PageLoaders, PageReads, PageReadsConfig } from "./pageChain"
import { linkVoucherUses } from "./paylink/paylinkExit"
import { sessionInvite, type Invite } from "./invite/loadInvite"
import { linkCashOutRescan, rebuildLinkCashOut } from "./paylink/linkCashOutRescan"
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
const NO_OLD_VERSION_WITHDRAWALS: ReadonlyStore<Loaded<OldVersionWithdrawal>> = memoryStore({
  records: [],
  hydrated: true,
}).readonly

const NO_HISTORY: ReadonlyStore<AccountHistory> = memoryStore<AccountHistory>({
  kind: "none",
}).readonly

const NO_CONTACTS: ReadonlyStore<ContactDirectory> = memoryStore<ContactDirectory>({
  contacts: [],
  hydrated: true,
  failed: false,
}).readonly

const UNBOUND: ReadonlyStore<boolean> = memoryStore(false).readonly

const NO_VAULT_SWAPS: ReadonlyStore<ReadonlyMap<string, readonly string[]>> = memoryStore<
  ReadonlyMap<string, readonly string[]>
>(new Map()).readonly

const NOT_REPLAYED: ReadonlyStore<boolean> = memoryStore(false).readonly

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
    milestones,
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
    milestones.passed({ movesReplayed: true }),
    derived([milestones.sync], (sync) => sync.syncing),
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
    requests,
    session.contacts ? derived([session.contacts.view], selectContactDirectory) : NO_CONTACTS,
    session.bugReports.list,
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
export const broadcastGate = (
  proving: Prover,
  now: () => number,
): Required<Pick<SipaBroadcastsDeps<ObsidionWallet>, "runExclusive" | "busy" | "describe">> => ({
  // Checked in the same synchronous block that registers the proof, so a user flow raised during
  // the attempt's reads makes it wait instead of colliding with it.
  runExclusive: async (attempt) => {
    if (provingBusy(proving.state.get())) return broadcastDeferral(now())
    let result!: Awaited<ReturnType<typeof attempt>>
    await proving.runBackground(async () => {
      result = await attempt()
    })
    return result
  },
  busy: () => provingBusy(proving.state.get()),
  describe: broadcastOperation,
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
  | "requests"
  | "backupRotation"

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
export interface FrontPage
  extends Pick<PageReads, "bridgeInProvider" | "bridgeInDeposits" | "spotPrices"> {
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
interface ReadParts extends RegistrationParts {
  railPending: RailQuery
  subscriptionChecks: ReturnType<typeof createSubscriptionChecks>
  sponsoredAllowance: SponsoredAllowance | null
  fasterOffer: FasterOffer
  moveCommands: ReturnType<typeof openMoves> | null
  savingsLine: ReadonlyStore<SavingsLine>
  investLine: ReadonlyStore<InvestLine>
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
  /** The account's XMTP client, which only a front that can build it runs; no messaging when missing. */
  messaging?: MessagingPort
  /**
   * Reads the published list of fixed bug reports on the page's network. The `notifications` group
   * needs it.
   */
  fixedBugReports?: FixedBugReports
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
  const runs = (group: TaskGroup) => !front.run || front.run.has(group)
  const { catchUp, markWalletOpened, fixedBugReports } = front
  if (!catchUp && runs("catchUp"))
    throw new WalletError("config.invalid", "the catchUp group runs without the catchUp port")
  if (!markWalletOpened && runs("reports"))
    throw new WalletError(
      "config.invalid",
      "the reports group runs without the markWalletOpened port",
    )
  if (!fixedBugReports && runs("notifications"))
    throw new WalletError(
      "config.invalid",
      "the notifications group runs without the fixedBugReports port",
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
        savingsValue: (token, shares) => sharesUsd(page.chain, token, shares),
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
  /** Where the account's inbox stands in its catch-up: "idle" while none runs. */
  const xmtpCatchUp = createXmtpCatchUp()
  /** The account's XMTP client and its inbox, while the page shows and once the first balance is read. */
  const messaging =
    front.messaging && signedIn && account && contacts && core.xmtpCursors && core.xmtpInbox
      ? openMessaging(front.messaging, {
          account,
          wallet,
          when: derived(
            [deps.visible, milestones.passed({ firstBalance: true })],
            (shown, read) => shown && read,
          ),
          xmtpCatchUp,
          xmtpInbox: core.xmtpInbox,
          identity: core.identity,
          contacts,
          xmtpCursors: core.xmtpCursors,
          requests: signedIn.requests,
          verifyTag: (tag) => verifyTag(page, tag),
          now: page.now,
        })
      : null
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
      moveReports({
        moves: session.moves,
        holdings: page.chain.holdings,
        telemetry: page.platform.telemetry,
        now: page.now,
      }),
      ...(session.backupRotations && session.backupFunnel
        ? [
            backupReports({
              rotations: session.backupRotations,
              operations: session.operations,
              funnel: session.backupFunnel,
              telemetry: page.platform.telemetry,
            }),
          ]
        : []),
    ]),
    ...tagged("notifications", [
      notificationStamps(sources, page.wallClock, notifications, page.now),
      claimReversalReports(sources, notifications, page.now),
      reorgReports(
        transfers.where("reorged", REORGED),
        withdrawals.list,
        page.wallClock,
        notifications,
      ),
      backupAddEndingReports(sources, notifications),
      ...(fixedBugReports
        ? [bugReportChecks({ reports: session.bugReports, check: fixedBugReports })]
        : []),
    ]),
    ...tagged(
      "contacts",
      signedIn && contacts
        ? [
            // The payer of each paid request becomes a full contact.
            payerApprovals({
              requests: signedIn.requests,
              rows: derived([signedIn.reads.paying], (rows) => rows.records),
              approve: (address) => contacts.approveContact(address),
            }),
            // One-time backfill for outgoing sends synced on older builds.
            sentRecipientApprovals({
              db,
              contacts,
              transfers,
              operations: session.operations,
            }),
            incomingRequestTrim(signedIn.requests),
            ensContactNames(contacts, page.chain.ensName),
          ]
        : [],
    ),
  ]
  /** What a rescan of withdrawals reads and writes, whoever's burns it reads. */
  const rescanDeps: RescanDeps = {
    store: withdrawals,
    deployment: () => page.chain.oxideTuple.read(),
    l1Symbol: (token) => tokenMetadata(page, token).then((m) => m.symbol),
    wake: () => void wake(session.withdrawalTracker),
    readExecutor: page.chain.retiredExecutorAt,
    multiStepExecutor: page.chain.multiStepExecutor,
    chain: page.chain,
    chainName: (chainId) =>
      page.config.features.across?.chains.find((c) => c.chainId === chainId)?.name,
    now: page.now,
  }
  /** A visitor's link page asks it for a cash-out another browser made. */
  const linkCashOuts = linkCashOutRescan({ wallet, contractService }, (chain, fragment) =>
    rebuildLinkCashOut(rescanDeps, chain, fragment),
  )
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
    const movesDeps = {
      db,
      moves: session.moves,
      withdrawals,
      now: page.now,
      activeSince: () => page.activeSince.get(),
      ports,
    }
    const moves = openMoves(movesDeps)
    const settle = settleMoves({ ...movesDeps, refreshBalance: () => scan.refreshBalance() })
    const holding = savingsLine(session, account, balanceStore)
    const invest = investLine(page, account, balanceStore)
    const bound = boundRails(ports)
    const rails = {
      bound: derived([bound], (rails) => rails.length > 0),
      vaultSwaps: derived([bound], vaultSwapTargets),
    }
    const rescan = rescanWithdrawals({ ...rescanDeps, onSighted: () => sighted.set(true) })
    const previousRescan = rescanWithdrawals({ ...rescanDeps, strict: true })
    const replay = replayMoves({ ...movesDeps, milestones, settle })
    const rebuild = withdrawalRescan({ wallet, account, token }, rescan, (account) =>
      investRescanTokens(page, account),
    )
    // A move into a vault the profile does not list binds its rail only once the rescan sights
    // its burn, so the replay counts only after the rescan.
    const savingsReplayed = derived(
      [rebuild.rescanned, replay.replayed],
      (rescanned, replayed) => rescanned && replayed,
    )
    const tasks: Listed[] = [
      ...tagged("scan", [scan.task]),
      ...tagged("withdrawals", [
        rebuild.task,
        releaseRequests({
          needs: { wallet, account, contractService },
          db,
          store: withdrawals,
          operations: session.operations,
          rails: () => page.chain.withdrawalRails().ready(),
          releaseDeployment: (portal) => releaseDeploymentOf(page.chain, portal),
          l1: () => page.chain.l1Client(),
          recoveredData: recoveredFinalizationData,
          busy: () => provingBusy(page.prover.state.get()),
          plan: (services, burns) => planReleaseRequests(session, services, burns),
          now: page.now,
        }),
      ]),
      ...tagged("savings", [
        savingsLookup({
          wallet,
          account,
          scan,
          lookup: async (_wallet, account) => {
            const [{ holdings }, spots] = await Promise.all([
              page.chain.holdings.read(),
              page.chain.spotHoldings.read(),
            ])
            const tokens = new Map(
              [...holdings, ...spots].map((h) => [h.held.l2Token.toLowerCase(), h.held]),
            )
            return [...tokens.values()].map((held) => async () => ({
              tokenService: await l2TokenService(page, account, held.l2Token),
            }))
          },
        }),
        settle,
        replay.task,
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
    // The previous account's deposit addresses are read (so burns to them are skipped), or there is none.
    const previousDeposits = memoryStore(false)
    if (previousAccount) {
      tasks.push(
        ...tagged("previousAccount", [
          previousAccountFind({ wallet, account, find: (ready) => previousAccount.locate(ready) }),
          previousAccountHistory({
            wallet,
            account,
            read: async (ready) => {
              const read = await previousAccount.readHistory(ready)
              if (read) previousDeposits.set(true)
              return read
            },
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
              transferEvents({
                source: createTransferEventSource({
                  wallet,
                  tokenAddress: token.metadata.address,
                  accountAddress: address,
                  contractService,
                }),
                db,
                now: page.now,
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
                now: page.now,
                db,
                token: token.metadata,
              })
              return complete
            },
            burns: ({ wallet, token }, address) =>
              previousRescan(wallet, address, [{ tokenService: token }]),
          }),
        ]),
      )
    } else {
      previousDeposits.set(true)
    }
    return {
      scan,
      ports,
      rails,
      moves,
      settle,
      holding,
      invest,
      claim,
      savingsReplayed,
      previousDeposits: previousDeposits.readonly,
      tasks,
    }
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
  if (contacts && work && pipeline) {
    writers.push(
      ...tagged("contacts", [
        l1HistoryContacts({
          db,
          contacts,
          withdrawals: withdrawals.list,
          deposits: sipaDeposits.view,
          moves: session.moves.view,
          ready: derived(
            [work.savingsReplayed, work.previousDeposits, pipeline.scanComplete],
            (replayed, previous, scanned) => replayed && previous && scanned,
          ),
        }),
      ]),
    )
  }
  if (previousAccount) stops.push(() => previousAccount.stop())
  const railPending: RailQuery = account
    ? sponsoredRail({ wallet, account, contractService }, session)
    : UNREAD
  const sipaAddresses =
    sipaKeys &&
    createSipaAddresses({
      page: page,
      store: sipaDeposits,
      wallet,
      keys: sipaKeys,
      discovery: sipaDiscovery,
      deployments,
      wakeBroadcasts,
    })
  const { receiveVisits, receiveCodes } = core
  /** Whom Receive's code is for. The registrations load after the Session's tasks start. */
  const codeOwner = receiveOwner(session, page.networkId)
  /** Receive's code, minted for the account's name once it is active. */
  const receive =
    signedIn && receiveVisits && token
      ? receiveCodeWork({
          visits: receiveVisits,
          needs: { contracts: contractService, token },
          deps() {
            const owner = codeOwner.get()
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
                auth: page.auth,
                payDetails: core.payDetails,
              },
              owner,
            )
          },
          now: page.now,
        })
      : null
  /** The session these parts belong to, once `openSession` has built it. */
  const member = memoryStore<Session | null>(null)
  const { backupRotations } = core
  /** The saved backup-passkey rotations the account's Task moves on; a visitor has none. */
  const rotation =
    account && backupRotations
      ? backupRotationWork({
          rotations: backupRotations,
          operations: session.operations,
          identity: session.identity,
          wallet,
          contractService,
          account,
          session: member.readonly,
          wake,
          now: page.now,
        })
      : null
  const registration = registrationWork(
    {
      registrationPayloads,
      sipaDeposits,
      withdrawals,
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
    },
    {
      wallet,
      contractService,
      hasAccount: Boolean(account),
      signedIn: () => {
        const { storageId, msk } = page.device.get()
        return storageId === namespace.id && msk !== null
      },
      wakeBroadcasts,
      railWatch: pipeline?.observedAt,
    },
  )
  const gate = broadcastGate(page.prover, page.now)
  const broadcasts = sipaBroadcasts<ObsidionWallet>({
    ...gate,
    executors: (wallet) => ({
      rotation: rotationExecutor(wallet, session),
      slot: slotExecutor(wallet, { ...session, sipaKeys, sipaDiscovery }),
      registration: registration.executor(wallet),
    }),
    wallet,
    db,
    store: sipaDeposits,
    operations: session.operations,
    txState: broadcastState,
    dropped: () => session.subscriptionChecks.forget(),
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
  /** What the account's other ways to pay and its split bills read; null for a visitor. */
  const requesting = signedIn && {
    ...session,
    network: page.config.network,
    requests: signedIn.requests,
    sipaAddresses,
    xmtpClient: messaging?.client ?? null,
  }
  const tasks: Listed[] = [
    ...tagged("bridgeIn", [bridgeIns.tracker, bridgeIns.rebuild]),
    // They need the page's wallet: demo mode has none, so they never run.
    ...tagged("sipa", [broadcasts.task]),
    ...tagged("fees", [fees.refuels]),
    ...tagged("registration", registration.tasks),
    ...tagged("sipa", pipeline ? [pipeline.check, pipeline.scan, pipeline.claim] : []),
    ...tagged("receive", receive ? [receive.task] : []),
    ...tagged("requests", [
      ...(core.payDetails && account
        ? [
            payDetailsRebuild({
              wallet,
              contractService,
              payDetails: core.payDetails,
              auth: page.auth,
            }),
          ]
        : []),
      ...(requesting ? [...payDetailsPublish(requesting), ...splitTasks(requesting)] : []),
    ]),
    ...tagged("backupRotation", rotation ? [rotation.work.task] : []),
    ...tagged("reorg", [
      reorg({
        wallet,
        transfers,
        withdrawals,
        operations,
        broadcasts: { db, store: sipaDeposits, operations },
        tracker: session.withdrawalTracker,
        now: page.now,
      }),
    ]),
    ...tagged("operations", [operationTasks.settle, operationTasks.interruptedSweep]),
    ...tagged("withdrawals", [linkCashOuts.task]),
    ...tagged("contacts", messaging ? messaging.tasks : []),
    ...(work?.tasks ?? []),
  ]
  const fasterOffer = page.loaders?.fasterOffer
    ? fasterOffers(page.query, {}, page.loaders.fasterOffer, page.now)
    : fasterOffers(
        page.query,
        { speedupEstimator: page.speedupEstimator, wallet, contractService },
        (_signal, { speedupEstimator, wallet, contractService }) =>
          loadFasterWithdrawal(session.burnDurations, page, {
            estimator: speedupEstimator,
            wallet,
            maxLatencyTip: async () =>
              (await loadClaimFpcRail(contractService, RAIL_REGISTERED)).rail.maxLatencyTip,
          }),
        page.now,
      )
  const { burnDurations } = session
  const fundingOffer = fundingOffers({ fasterOffer, burnDurations, wallet, contractService, page })
  const backupAddRelease = backupAddReleases(page.query, burnDurations, {
    wallet: page.wallet,
    speedupEstimator: page.speedupEstimator,
  })
  const keys = accountKeys(page.query, {
    page: page,
    auth: page.auth,
    device: page.device,
    wallet,
    contractService,
  })
  stops.push(readKeysOnDone(keys, rotationView(session), session.identity))
  const moveQuote = work ? moveQuotes(page.query, work.ports) : null
  const vaultSwapQuote = work ? vaultSwapQuotes(page.query, work.ports) : null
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
      ...registration.named,
      settleMoves: work?.settle ?? null,
    },
    /** Called with the built session once its runtime runs these tasks. */
    started(built) {
      member.set(built)
      // Another account, network or name, or the name turning active, opens Receive's code again.
      if (receive && runs("receive")) stops.push(codeOwner.subscribe(() => void wake(receive.task)))
      // A record written while the Task waits on its cadence is resumed at once.
      if (rotation && runs("backupRotation"))
        stops.push(rotation.resumeKeys.subscribe(() => void wake(rotation.work.task)))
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
      xmtpClient: messaging?.client ?? null,
      xmtpCatchUp: xmtpCatchUp.readonly,
      ...registration.parts,
      /** Why the account cannot ride the sponsored rail yet; undefined until the first read. */
      railPending,
      /** The passkeys installed on the account, read while the Passkeys sheet shows. */
      accountKeys: keys,
      /** A backup add's one-key account balances, read while Home counts them. */
      oneKeyBalances: oneKeyBalances(
        page.query,
        { wallet, contractService },
        (account, _signal, chain) => readOneKeyAccount(page.chain, chain, account),
      ),
      /** The backup entry's chain reads, read while the entry can show. */
      backupChainReads: backupChainReads(page.query, session),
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
      /** The tip of the burn that funds a registration, which a link's voucher pays. */
      fundingOffer,
      /** When a backup add's funding is released, by its landing. */
      backupAddRelease,
      /** The saved rotations' Task, drives and steps; null for a visitor. */
      backupRotation: rotation?.work ?? null,
      /** A rotated wallet's previous account; null for a visitor. */
      previousAccount,
      /** The moves' commands; null for a visitor. */
      moveCommands: work?.moves ?? null,
      /** What a move costs and lands; null for a visitor. */
      moveQuote,
      /** What a swap between two holdings costs and lands; null for a visitor. */
      vaultSwapQuote,
      /** What a move costs and lands as the Move funds sheet shows it, priced on those two. */
      movePrice: movePrices(page.query, { moveQuote, vaultSwapQuote }),
      /** What a withdrawal of an investing asset as ETH costs and pays. */
      investWithdrawQuote: investWithdrawQuotes(page.query, page),
      /** Whether a late executor withdrawal's release runs, read as its exit sheet opens. */
      executorRelease: executorReleases(page.query, {
        wallet,
        account,
        withdrawals,
        chain: page.chain,
      }),
      /** Each link's status, read again while a page follows it. */
      linkStatus: linkStatuses(
        page.query,
        { wallet, contractService },
        (fragment, held: LinkStatus | undefined, signal, chain) =>
          readLinkStatus(session, chain, fragment, held, signal),
      ),
      /** The voucher uses each link's escrow still holds, read afresh for each screen that opens. */
      linkVouchers: linkVouchers(
        page.query,
        { wallet, contractService },
        (fragment, token, chain) => linkVoucherUses(session, chain, fragment, token),
      ),
      /** Rebuilds the cash-out of a link the visitor page shows as claimed. */
      linkCashOutRescan: { want: linkCashOuts.want },
      /** Whether a link created now can carry a voucher, read afresh for each screen that opens. */
      voucherAvailable: newLinkVouchers(page.query, () => voucherAvailable({ session })),
      /** The account's invite code, and whether a referral is credited. */
      invite: sessionInvite(page.query, session),
      /** The holdings each holding can swap into. */
      vaultSwapTargets: work?.rails.vaultSwaps ?? NO_VAULT_SWAPS,
      /** Whether the account can release or recover a stalled move itself. */
      movesBound: work?.rails.bound ?? UNBOUND,
      /** The rescan finished and the replay read every rail bound now; never for a visitor. */
      savingsReplayed: work?.savingsReplayed ?? NOT_REPLAYED,
      /** The Savings line and its figures; a visitor holds none. */
      savingsLine: work?.holding ?? NO_SAVINGS,
      /** The investing assets and their figures; a visitor holds none. */
      investLine: work?.invest ?? NO_INVEST,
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
      rotation?.work.deps.close()
      registration.close()
      sipaDiscovery.close()
      messaging?.client.close()
    },
  }
}

declare module "@obsidion/front-core/headless" {
  interface SessionParts {
    requests: Requests
    linkStatus: LinkStatuses
    linkVouchers: ReturnType<typeof linkVouchers>
    voucherAvailable: ReturnType<typeof newLinkVouchers>
    invite: QueryEntry<Invite>
    demoDepositAddress: ((tag: string) => ShownAddress) | undefined
    onboardingMock: (() => OnboardingMock | null) | undefined
    registrationPayloads: RegistrationPayloads
    oweRegistrationBroadcast: NonNullable<OxideResumeDeps["oweBroadcast"]>
    holdBroadcast: (address: string) => () => void
    registrationFront: RegistrationRebuildFront
    moveQuote: ReturnType<typeof moveQuotes> | null
    vaultSwapQuote: ReturnType<typeof vaultSwapQuotes> | null
    movePrice: MovePrices
    vaultSwapTargets: ReadonlyStore<ReadonlyMap<string, readonly string[]>>
    movesBound: ReadonlyStore<boolean>
    savingsReplayed: ReadonlyStore<boolean>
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
