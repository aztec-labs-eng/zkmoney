/**
 * The web's part of a session: the Tasks and parts of each domain it still wires over the session's
 * core, which wallet-features' builder joins to the shared ones. `openSession` takes them through
 * its deps, so `session/` imports no feature.
 */
import type { Holding } from "@obsidion/core/oxide"
import {
  BroadcastDeferred,
  TransferEventScanner,
  bestEffort,
  bridgeInRebuild,
  bridgeInTracker,
  createBackupNudges,
  createDoublerGames,
  createCatchUp,
  createRequests,
  createTagForwardResolver,
  claimReversalReports,
  derived,
  ensContactNames,
  liveStore,
  memoryStore,
  mergedRows,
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
  type SavingsLine,
  type Task,
  type SipaBroadcastsDeps,
  type SessionDeps,
  type SignInDeps,
  type SipaProcessingState,
  type Service,
  type SponsoredAllowance,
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
  type FasterOffer,
  loadFasterWithdrawal,
  rotationView,
  savedRotations,
} from "@obsidion/front-core"
import { resolveAssetConstants } from "@obsidion/front-core/assets"
import {
  PaylinkService,
  createTransferEventSource,
  encodePaylinkInline,
  type ObsidionWallet,
  type TokenService,
} from "@obsidion/sdk"
import type {
  AccountReads,
  AccountScan,
  FrontWork,
  SharedWork,
} from "@obsidion/wallet-features/engine/sessionTasks"
import {
  selectAccountHistory,
  type AccountHistory,
} from "@obsidion/wallet-features/engine/backupPasskey/accountHistory"
import { backupAddReleases } from "@obsidion/wallet-features/engine/backupPasskey/backupAddTime"
import {
  accountKeys,
  readKeysOnDone,
} from "@obsidion/wallet-features/engine/backupPasskey/accountKeys"
import { webAccountRecordState } from "@obsidion/wallet-features/engine/migration/createWebMetadataMigration"
import {
  metadataRecordStates,
  oldVersionsByRecord,
} from "@obsidion/wallet-features/engine/migration/metadataRecord"
import { getPreviousAccountWatcher } from "../features/backupPasskey/previousAccount"
import { backupPasskeySettingsEnabled } from "../config/features"
import { l1PublicClient } from "../config/oxideTuple"
import { signInDeps } from "../features/identity/signInDeps"
import {
  oweRegistrationBroadcast,
  registrationExecutor,
  type RegistrationPayloads,
  type RegistrationRebuildFront,
} from "@obsidion/wallet-features/engine/broadcasts/registrationExecutor"
import { rotationExecutor } from "@obsidion/wallet-features/engine/broadcasts/rotationBroadcastExecutor"
import { slotExecutor } from "@obsidion/wallet-features/engine/broadcasts/slotExecutor"
import { resolveTagForCommit } from "@obsidion/wallet-features/engine/contacts/registryResolution"
import { movedAccountCatchUp } from "@obsidion/wallet-features/engine/identity/movedAccountCatchUp"
import {
  fundDeposit,
  type FundDepositParams,
} from "@obsidion/wallet-features/engine/deposit/fundDeposit"
import {
  bridgeFills,
  listedBridgeSymbol,
} from "@obsidion/wallet-features/engine/deposit/bridgeChains"
import { bridgeFillDetectors } from "../session/bridgeFillDetectors"
import { createSipaAddresses } from "@obsidion/wallet-features/engine/deposit/sipaAddresses"
import { sipaPipeline } from "@obsidion/wallet-features/engine/deposit/sipaTasks"
import { historicImports } from "@obsidion/wallet-features/engine/migration/historicActivityImport"
import { upgradeStatusStore } from "../features/migration/migrationDialog"
import { upgradeLockReads } from "@obsidion/wallet-features/engine/migration/upgradeLock"
import {
  bell,
  bellRows,
  notificationSources,
} from "@obsidion/wallet-features/notifications/notifications"
import { claimPublishesAddress } from "@obsidion/wallet-features/engine/paylink/ticketContinuation"
import { TICKET_CLAIM_IO, ticketClaim } from "@obsidion/wallet-features/engine/paylink/ticketClaim"
import { claimVerdictNow } from "../features/actionGate"
import { admissionRules, askRules } from "../features/registration/askRules"
import { registrationPricing } from "@obsidion/wallet-features/engine/registration/registrationPricing"
import { registrationRecovery } from "@obsidion/wallet-features/engine/registration/registrationRecovery"
import {
  registrationDetection,
  registrationEntry,
  registrationHeal,
  registrationIdentity,
  registrationRederive,
  registrationRefunds,
} from "@obsidion/wallet-features/engine/registration/registrationTasks"
import {
  buildWebDetectionDeps,
  registrationRebuildFront,
} from "../features/registration/webRegistration"
import { runDetectionTick } from "@obsidion/wallet-features/engine/registration/registrationDetection"
import {
  movesPorts,
  shareRescanTokens,
} from "@obsidion/wallet-features/engine/savings/movesSession"
import { NO_SAVINGS, savingsLine } from "@obsidion/front-core"
import { l2TokenService } from "@obsidion/wallet-features/token/l2TokenService"
import { upgradePricing } from "@obsidion/wallet-features/engine/migration/upgradeRunAccount"
import { readSponsoredAllowance, sponsorDeps } from "../features/allowance/readAllowance"
import { sessionDoubler } from "../features/doubler/doublerReads"
import { flowCancelled } from "@obsidion/wallet-features/operations/flowCancelled"
import { WalletError } from "@obsidion/core/errors"
import { claimSponsorContext, RAIL_REGISTERED } from "@obsidion/front-core/headless"
import { readAllowanceUsage } from "../features/allowance/readAllowanceUsage"
import { settleOldVersionWithdrawal } from "@obsidion/wallet-features/engine/withdraw/oldVersionWithdrawals"
import {
  rescanWithdrawals,
  withdrawalRescan,
  type RescanDeps,
} from "@obsidion/wallet-features/engine/withdraw/withdrawGateway"
import { createContactsByL2 } from "@obsidion/wallet-features/engine/contacts/inboxPorts"
import { saveIdentity } from "../session/account"
import { signedInAccount } from "../session/session"
import { reloadIfSessionSwitched } from "../session/sessionReload"
import { stillCommitted } from "../session/stillCommitted"
import { acrossBridge } from "../session/walletChains"
import { getL1Clients } from "../session/l1Wallet"
import { contractAddresses } from "../session/contractAddresses"
import { activityReads, contactActivity, feedBase, feedSources } from "../ui/activity/feedSources"
import { backupReports } from "./backupReports"
import { walletOpenedReport } from "./walletOpenedReport"
import { withdrawReports } from "./withdrawReports"
import type { ShownAddress } from "@obsidion/wallet-features/sipa/depositTarget"
import type { OnboardingMock } from "@obsidion/wallet-features/engine/onboarding/signupFlow"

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

/** The stores and services `openSession` builds the features over. */
type Core = Parameters<SessionDeps["features"]>[0]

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
function accountHistory(session: Core): ReadonlyStore<AccountHistory> {
  if (!session.backupRotations) return NO_HISTORY
  return derived(
    [
      getPreviousAccountWatcher().state,
      session.savedPreviousAccount.address,
      session.backupRotations.view,
    ] as const,
    (state, saved, rotations) => selectAccountHistory(state, saved, savedRotations(rotations)),
  )
}

/** What the feed, the bell and the contact lists read, and the watchers that write from them. */
function views(session: Core, pricing: ReadonlyStore<UpgradePricing>) {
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
  const sources = notificationSources(
    base,
    rows,
    session.identity,
    milestones,
    session.registrations.view,
    session.operations,
    session.savedPreviousAccount.address,
  )
  // Home: the window, with every pending row and request payment.
  const homeRows = mergedRows([transfers.view, reads.pending, reads.paying, reads.transfers])
  let history: ReadonlyStore<AccountHistory> | undefined
  return {
    requests,
    reads,
    base,
    homeRows,
    feed: feedSources(base, homeRows),
    contactActivity: contactActivity(transfers, reads, requests, withdrawals, sipaDeposits),
    bell: bell(sources, pricing, notifications, session.page.wallClock),
    sources,
    /** Only Settings reads it, so it is built on first read. */
    get accountHistory() {
      return (history ??= accountHistory(session))
    },
  }
}

/**
 * Every SIPA broadcast this wallet owes is proven one at a time, after the user's own transaction:
 * local proving is single-flight, so an attempt never starts under another proof.
 */
const broadcastGate = (
  proving: Prover,
): Required<Pick<SipaBroadcastsDeps<ObsidionWallet>, "runExclusive" | "busy" | "describe">> => ({
  // Checked in the same synchronous block that registers the proof, so a user flow raised during
  // the attempt's reads makes it wait instead of colliding with it.
  runExclusive: async (attempt) => {
    if (provingBusy(proving.state.get())) throw new BroadcastDeferred(Date.now())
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

/**
 * Builds the web's Tasks and parts over a session's core; `accountScan` builds the shared ones, and
 * `shared` holds the shared Tasks it lists and the refuel's owe.
 */
export function sessionFront(
  core: Core,
  accountScan: (reads: AccountReads) => AccountScan,
  { fees, operations: operationTasks }: SharedWork,
): FrontWork {
  const { deps, db, transfers, withdrawals, sipaDeposits, notifications, milestones } = core
  const { namespace, wallet, contractService, signIn } = deps
  const { account, token, wake, contacts, balanceStore, page } = core
  /** The core with the page's auth, device and lock, and its sponsored flows' checks and refuels. */
  const session = {
    ...core,
    auth: page.auth,
    device: page.device,
    sessionLock: page.sessionLock,
    subscriptionChecks: createSubscriptionChecks(page.query),
    oweFpcRefuel: fees.oweFpcRefuel,
  }
  const stops: Array<() => void> = []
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
    const built = opened.get() ?? views(session, runPricing)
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
  const writers = [
    operationTasks.provingMarks,
    withdrawReports({
      page: session.page,
      withdrawals,
      funnel: session.withdrawFunnel,
      claims: session.owedClaims,
    }),
    ...(session.backupRotations && session.backupFunnel
      ? [backupReports({ rotations: session.backupRotations, funnel: session.backupFunnel })]
      : []),
    notificationStamps(sources, page.wallClock, notifications, page.now),
    claimReversalReports(sources, notifications, page.now),
    ...(signedIn && contacts
      ? [
          // The payer of each paid request becomes a full contact.
          payerApprovals({
            requests: signedIn.requests,
            rows: derived([signedIn.reads.paying], (rows) => rows.records),
            approve: (address) => contacts.approveAutoAdded(address),
          }),
          ensContactNames(contacts, page.chain.ensName),
        ]
      : []),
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
      { ...owner, registrationFront: registrationRebuildFront(session.page.config, owner) },
      {
        ...TICKET_CLAIM_IO,
        open: async (own, address) =>
          (await claimVerdictNow(own.page, address, own.backupRotations)) === "open",
      },
    )
    const { scan, paylinks } = accountScan({
      account,
      token,
      balanceStore,
      resolveTag: (tag) => resolveTagForCommit(deps.page, tag),
      contactsByL2: () => createContactsByL2(contacts),
      transactions: () =>
        mergedRows([transfers.view, open().reads.pending, open().reads.transfers]),
      endpointScope: () => deps.page.config.nodeEndpointDigest,
      secretKey: () => page.auth.getSecretKey(),
      linkFor: (params) => `${location.origin}/link#${encodePaylinkInline(params)}`,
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
      deployment: () => session.page.chain.oxideTuple.read(),
      l1Symbol: (token) => tokenMetadata(session.page, token).then((m) => m.symbol),
      wake: () => void wake(session.withdrawalTracker),
      readExecutor: session.page.chain.withdrawalExecutorAt,
      chain: session.page.chain,
      chainName: (chainId) =>
        acrossBridge(session.page.config)?.chains.find((c) => c.chainId === chainId)?.name,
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
    const tasks = [
      scan.task,
      withdrawalRescan({ wallet, account, token }, rescan, (account) =>
        shareRescanTokens(page, account),
      ),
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
      oldVersionWithdrawalTask({
        wallet,
        records: session.rollup.oldVersionWithdrawals(),
        settle: (id, wallet) =>
          settleOldVersionWithdrawal(session.page, refundedMoves(session), id, (hash) =>
            broadcastState(wallet, hash),
          ),
      }),
      ...historicImports(
        wallet,
        { storageId: signIn.storageId, contacts },
        { ...session, namespace, device: page.device, sessionLock: page.sessionLock },
      ),
      paylinks.task,
      claim,
      movedAccountCatchUp(
        {
          session: {
            ...session,
            auth: page.auth,
            device: page.device,
            database: deps.database,
            sessionLock: page.sessionLock,
            namespace,
            page,
          },
          wallet,
          account,
          contractService,
        },
        {
          savedRotations: (session) => savedRotations(rotationView(session).get()),
          stillCommitted,
          signInDeps,
          applySnapshot: (session, snapshot) => signedInAccount(session).apply(snapshot),
          saveIdentity,
          reload: reloadIfSessionSwitched,
        },
      ),
      ...(metadataRecordState
        ? [oldVersionsByRecord({ account, record: metadataRecordState, milestones })]
        : []),
      walletOpenedReport({ account, database: deps.database, now: deps.page.now }),
    ]
    const previous = signIn.previousAccount
    if (previous) {
      tasks.push(
        previousAccountFind({ wallet, account, find: (ready) => previous.locate(ready) }),
        previousAccountHistory({ wallet, account, read: (ready) => previous.readHistory(ready) }),
        previousAccountScan({
          now: deps.page.now,
          wallet,
          account,
          token,
          contractService,
          previousAccount: (ready) => previous.registeredAddress(ready),
          tag: () => session.identity.get().value?.handle,
          endpointScope: () => deps.page.config.nodeEndpointDigest,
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
              tags: createTagForwardResolver((tag) => resolveTagForCommit(deps.page, tag)),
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
              endpointScope: deps.page.config.nodeEndpointDigest,
              signal,
              paylinkService: new PaylinkService(wallet, account, token, contractService),
              linkFor: (params) => `${location.origin}/link#${encodePaylinkInline(params)}`,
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
      )
    }
    return { scan, ports, rails, moves, settle, holding, claim, tasks }
  }
  const work =
    signIn && account && token && contacts && balanceStore
      ? accountWork(signIn, account, token, contacts, balanceStore)
      : null
  const sipaKeys = account
    ? openSipaKeys(deps.page, wallet, account, () => page.auth.getSecretKey())
    : null
  const sipaDiscovery = openSipaDiscovery(deps.page, wallet, session.contractService)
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
  const deployments = resolverDeployments(page.query, deps.page)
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
          page: deps.page,
        })
      : null
  const previous = signIn?.previousAccount
  if (previous) {
    stops.push(
      previous.serve({
        session,
        saved: session.savedPreviousAccount,
        pipeline,
        savingsValue: async (token, shares) => {
          const { holdings } = await page.chain.holdings.read()
          const holding = holdings.find((h) => h.held.l2Token.toLowerCase() === token.toLowerCase())
          return holding && holdingUsd(shares, await page.chain.holdingPrice(holding).read())
        },
      }),
    )
  }
  const railPending: RailQuery = account
    ? sponsoredRail({ wallet, account, contractService }, session)
    : UNREAD_RAIL
  const sipaAddresses =
    sipaKeys &&
    createSipaAddresses({
      page: deps.page,
      store: sipaDeposits,
      wallet,
      keys: sipaKeys,
      discovery: sipaDiscovery,
      identity: session.identity,
      railPending,
      wakeBroadcasts,
      wake,
    })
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
  const registrationFront = registrationRebuildFront(session.page.config, registrationBroadcasts)
  const registrationReads = keyedService("registrationReads", { retry: "manual" }, () =>
    buildWebDetectionDeps(session.page.config, registrationBroadcasts),
  )
  const detection = registrationDetection(
    session.registrations,
    registrationReads,
    session.page.now,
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
    save: (identity) => saveIdentity(deps.page, identity),
    now: session.page.now,
  })
  const recovery = registrationRecovery(askRules, registrationBroadcasts)
  const refunds = registrationRefunds({ ...registrationBroadcasts, recovery })
  // A visitor's claim prices its link's split too.
  const pricing = registrationPricing(
    page.query,
    chainPricing(() => session.page),
    askRules,
  )
  const funding = fundingTransfers(
    page.query,
    chainFunding(() => session.page),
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
    linkFunds: (record) => claimPublishesAddress(session.page.platform.storage.tabStash, record),
    confirmTag,
    now: session.page.now,
  })
  const gate = broadcastGate(page.prover)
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
    now: session.page.now,
  })
  const { operations } = session
  const { config } = session.page
  const { originChain: origin } = session.page.chain
  const bridgeProvider = valueOf(session.page.bridgeInProvider) ?? undefined
  const acrossDeposits = valueOf(session.page.bridgeInDeposits) ?? undefined
  const bridgeIns = {
    tracker: bridgeInTracker({
      store: session.bridgeIns,
      provider: () => bridgeProvider,
      origin,
      now: session.page.now,
    }),
    rebuild: bridgeInRebuild({
      db,
      deposits: sipaDeposits,
      bridgeIns: session.bridgeIns,
      fills: bridgeFills(session.page, bridgeFillDetectors(config)),
      provider: (bridge) => ({ across: acrossDeposits }[bridge]),
      origin,
      listsChain: (chainId) => !!acrossBridge(config)?.chains.some((c) => c.chainId === chainId),
      listedSymbol: (chainId, token) => listedBridgeSymbol(config, chainId, token),
      landingDecimals: async (token) => (await tokenMetadata(session.page, token)).decimals,
      now: session.page.now,
    }),
  }
  const tasks = [
    bridgeIns.tracker,
    bridgeIns.rebuild,
    // They need the page's wallet: demo mode has none, so they never run.
    broadcasts.task,
    fees.refuels,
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
    ...(pipeline ? [pipeline.check, pipeline.scan, pipeline.claim] : []),
    ...(sipaAddresses ? [sipaAddresses.pool] : []),
    reorg({
      wallet,
      transfers,
      withdrawals,
      operations,
      tracker: session.withdrawalTracker,
      onOutcome: (outcome) =>
        void bestEffort("unknown", recordReorgOutcome(notifications, outcome, deps.page.now)),
    }),
    operationTasks.settle,
    operationTasks.interruptedSweep,
    ...(work?.tasks ?? []),
  ]
  const fasterOffer = fasterOffers(
    page.query,
    page.loaders.fasterOffer ??
      ((signal) => loadFasterWithdrawal(session.burnDurations, session.page, signal)),
    page.now,
  )
  const backupAddRelease = backupAddReleases(page.query, session.burnDurations, () => session.page)
  const keys = accountKeys(page.query, {
    page: deps.page,
    auth: page.auth,
    device: page.device,
    wallet,
    contractService,
  })
  stops.push(readKeysOnDone(keys, rotationView(session), session.identity))
  const doublerGames = signIn ? createDoublerGames({ db }) : null
  return {
    tasks: [...tasks, ...writers],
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
      stops.push(page.prover.state.subscribe(() => gate.busy() || void wake(broadcasts.task)))
      // The ticket claim waits on this page's own state as well as the chain's: the signup's registration and burn
      // records, the upgrade check its verdict reads, and the user's flows and the background proofs it yields to.
      // It runs as soon as any changes, not on its next pass.
      const claim = work?.claim
      if (claim) {
        const wakeClaim = () => void wake(claim)
        stops.push(
          page.prover.state.subscribe(wakeClaim),
          withdrawals.list.subscribe(wakeClaim),
          page.claims.state.subscribe(wakeClaim),
          session.registrations.view.subscribe(wakeClaim),
          upgradeStatusStore.subscribe(wakeClaim),
          ...upgradeLockReads.map((store) => store.subscribe(wakeClaim)),
        )
      }
    },
    parts: {
      auth: page.auth,
      device: page.device,
      sessionLock: page.sessionLock,
      signup: page.signup,
      pastUser: page.pastUser,
      claims: page.claims,
      onboardingMock: page.onboardingMock,
      demoDepositAddress: page.demoDepositAddress,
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
      /** Who funded each registration address, read while a view subscribes. */
      fundingTransfers: funding,
      /** Why the account cannot ride the sponsored rail yet; undefined until the first read. */
      railPending,
      /** The contracts the settings list, read while a view subscribes. */
      contractAddresses: contractAddresses(page.query, { contractService, wallet }),
      /** The passkeys installed on the account, read while the Passkeys sheet shows. */
      accountKeys: keys,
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
      /** Sends `params` from the connected L1 wallet and stamps the transfer on its deposit. */
      fundDeposit(params: FundDepositParams) {
        const { config } = session.page
        return fundDeposit(params, {
          deposits: sipaDeposits,
          wakeBroadcasts,
          tuple: () => session.page.chain.oxideTuple.read(),
          config,
          publicClient: l1PublicClient(config),
          pace: page.pace,
          tokenMetadata: (token) => tokenMetadata(session.page, token),
          displayFacts: (token) => loadDepositDisplayFacts(session.page, token),
          balance: (account, token) => readL1DepositTokenBalance(account, token, session.page),
          l1Clients: (chainId, from) => getL1Clients(page.wagmi, chainId, from),
          desktop: page.platform.l1,
        })
      },
      /** The faster withdrawal's tip. */
      fasterOffer,
      /** When a backup add's funding is released, by its landing. */
      backupAddRelease,
      /** The moves' commands; null for a visitor. */
      moveCommands: work?.moves ?? null,
      /** What a move costs and lands; null for a visitor. */
      moveQuote: work ? moveQuotes(page.query, work.ports) : null,
      /** What a swap between two holdings costs and lands; null for a visitor. */
      vaultSwapQuote: work ? vaultSwapQuotes(page.query, work.ports) : null,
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
      /** When the account's nudges to add a backup passkey were put off; none without the add. */
      backupNudges: signIn && backupPasskeySettingsEnabled ? createBackupNudges({ db }) : null,
      get requests() {
        return open().requests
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
      /** The doubler games this account opened; a visitor opens none. */
      doublerGames,
      /** Each doubler link's client and game, and opening new games; a visitor cannot play. */
      doubler: sessionDoubler({
        query: page.query,
        read: async () => ({
          wallet: await wallet.ready(),
          contractService: await contractService.ready(),
        }),
        signer:
          account &&
          (async () => {
            const kit = await sponsorDeps({ ...session, sipaDiscovery })
            const [sponsor, teeSigner, masterSecret] = await Promise.all([
              claimSponsorContext(kit, RAIL_REGISTERED),
              session.teeSigner.ready(),
              page.auth.getSecretKey(),
            ])
            if (!masterSecret) throw new WalletError("account.unlockWithPasskey")
            return {
              wallet: kit.wallet,
              contractService: kit.contractService,
              account: kit.account,
              masterSecret,
              sponsor,
              teeSigner,
            }
          }),
        games: doublerGames,
        now: page.now,
        seconds: page.seconds,
        operator: token && {
          operations: session.operations,
          prover: page.prover,
          cancelled: flowCancelled(page.platform),
          rowBase:
            page.loaders.doublerRowBase ??
            (async () => {
              const [w, info] = await Promise.all([
                wallet.ready(),
                token.ready().then((t) => t.fetchTokenInformation()),
              ])
              const asset = resolveAssetConstants(deps.page.config.network).DAI
              return {
                networkId: w.networkId.toLowerCase(),
                token: { ...info, logo: asset.logo, price: asset.price, amount: 0 },
              }
            }),
        },
        fakes: page.loaders,
      }),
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

declare module "@obsidion/front-core" {
  interface SessionParts {
    requests: Requests
    demoDepositAddress: ((tag: string) => ShownAddress) | undefined
    onboardingMock: (() => OnboardingMock | null) | undefined
    registrationPayloads: RegistrationPayloads
    oweRegistrationBroadcast: NonNullable<OxideResumeDeps["oweBroadcast"]>
    holdBroadcast: (address: string) => () => void
    registrationFront: RegistrationRebuildFront
    fasterOffer: FasterOffer
    moveCommands: ReturnType<typeof openMoves> | null
    moveQuote: ReturnType<typeof moveQuotes> | null
    vaultSwapQuote: ReturnType<typeof vaultSwapQuotes> | null
    vaultSwapTargets: ReadonlyStore<ReadonlyMap<string, readonly string[]>>
    recoverableRails: ReadonlyStore<ReadonlySet<MoveRail>>
    runnableRails: ReadonlyStore<ReadonlySet<MoveRail>>
    savingsLine: ReadonlyStore<SavingsLine>
  }
  interface SessionTasks {
    sipaBroadcasts: Task
    settleMoves: Task | null
  }
  interface SessionTasks {
    bridgeInTracker: Task
    bridgeInRebuild: Task
    sipaCheck: Task | null
    sipaScan: Task | null
    sipaClaim: Task | null
  }
}
