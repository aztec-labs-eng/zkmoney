/**
 * The account's stores, resources and tasks, built once per page and handed down by `useSession`. A
 * page serves one account: another account's sign-in reloads the page (`reloadIfSessionSwitched`),
 * so nothing here follows an account change. A page with no account, such as a link's visitor, runs on
 * the anonymous namespace until its first sign-in replaces it; its views and their watchers start
 * only once something reads them.
 */
import {
  WalletError,
  WalletSyncCoordinator,
  accountResource,
  balanceScope,
  bestEffort,
  createActivity,
  createBalances,
  createCatchUp,
  createMilestones,
  createNotifications,
  createRequests,
  createSavedPreviousAccount,
  createTagForwardResolver,
  createSipaDeposits,
  createWithdrawals,
  derived,
  memoryStore,
  oldVersionWithdrawalTask,
  previousAccountHistory,
  previousAccountScan,
  rebuildPaylinks,
  reorg,
  sipaBroadcasts,
  savingsLookup,
  startRuntime,
  teeSignerResource,
  tokenResource,
  transferScan,
  TransferEventScanner,
  useStore,
  watchNotifications,
  watchPayerApprovals,
  withdrawalTracker,
  type AccountResource,
  type AccountStorage,
  type Activity,
  type Balances,
  type BalanceSource,
  type BalanceStorage,
  type CatchUp,
  type ContactStorage,
  type Database,
  type Milestones,
  type Notifications,
  type OperationStore,
  type ReadonlyStore,
  type RecordSet,
  type SipaDeposit,
  type Resource,
  type SipaDeposits,
  type SipaBroadcastsDeps,
  type SipaProcessingObserver,
  type SipaProcessingState,
  type Task,
  type TeeSignerSource,
  type TokenStorage,
  type TrackerRails,
  type Withdrawals,
} from "@obsidion/front-core"
import type { Fr } from "@aztec-labs/aztec.js/fields"
import {
  PaylinkService,
  createTransferEventSource,
  createWalletSyncSource,
  encodePaylinkInline,
  type AlphaAuthService,
  type ContractService,
  type Network,
  type ObsidionAccount,
  type ObsidionWallet,
  type TokenService,
} from "@obsidion/sdk"
import { useEffect } from "react"
import { getConfig } from "../config/env"
import { getOxideTuple, l1PublicClient } from "../config/oxideTuple"
import { broadcastState } from "../features/broadcasts/broadcastState"
import {
  createFundingStamps,
  fundDeposit,
  type FundDepositParams,
} from "../features/deposit/fundDeposit"
import { readL1DepositTokenBalance } from "../features/deposit/l1DepositTokenBalance"
import { getL1Clients } from "../features/deposit/l1Wallet"
import { loadDepositDisplayFacts, tokenMetadata } from "../features/deposit/loadDepositFacts"
import { createSipaAddresses } from "../features/deposit/sipaAddresses"
import {
  resolverDeploymentsResource,
  sipaDiscoveryResource,
  sipaKeysResource,
} from "../features/deposit/sipaRail"
import { sipaPipeline } from "../features/deposit/sipaTasks"
import { resolveTagForCommit } from "../features/contacts/registryResolution"
import { walletIdentity } from "../features/identity/walletIdentity"
import { historicImports } from "../features/migration/historicActivityImport"
import {
  bell,
  bellRows,
  notificationSources,
  recordReorgOutcome,
} from "../features/notifications/notifications"
import { interruptedSweep, operationsSettle } from "../features/operations/operationsTasks"
import { openSavings, savingsRescanToken } from "../features/savings/savingsGateway"
import { savingsMovesReplay, savingsResource } from "../features/savings/savingsTasks"
import { settleOldVersionWithdrawal } from "../features/withdraw/oldVersionWithdrawals"
import { withdrawalRescan } from "../features/withdraw/withdrawGateway"
import { wallClock } from "../lib/clock"
import { isDesktopL1SubmitActive, submitViaDesktopBridge } from "./desktopBridge"
import {
  activityReads,
  contactActivity,
  mergedRows,
  feedBase,
  feedSources,
  oldVersionWithdrawalRecords,
  registrationRecords,
} from "../ui/activity/feedSources"
import { pageSessionDeps } from "./sessionDeps"
import { getActiveStorageId } from "./storage/activeStorage"
import { legacyUnlisted } from "./storage/requests"
import { SIPA_SLOTS_PREFIX, WEB_STORAGE_PREFIX } from "./storage/storageKeys"
import { createContactsByL2 } from "./xmtp/adapters"

/** `id` is null for the namespace a page with no account writes under. */
export type Namespace = { readonly id: string | null; readonly prefix: string }

export const namespaceOf = (id: string | null): Namespace => ({
  id,
  prefix: WEB_STORAGE_PREFIX + (id ? `${id}.` : ""),
})

/** The committed account's namespace, or the anonymous one when there is none. */
export const activeNamespace = (): Namespace => namespaceOf(getActiveStorageId())

/** What an account's session reads beside what every session does. */
export interface SignInDeps {
  storageId: string
  accounts: AccountStorage
  balances: BalanceStorage
  tokens: TokenStorage
  contacts: ContactStorage
  auth(wallet: ObsidionWallet): AlphaAuthService
  createToken(wallet: ObsidionWallet, account: ObsidionAccount): Promise<TokenService>
  /** The account a sign-in just built: the unlock returns it. */
  handoff?: ObsidionAccount
  /** A rotated wallet's previous account, whose history its own scans read. */
  previousAccount?: {
    /** The account once the PXE can read its events; undefined while there is none. */
    registeredAddress(): Promise<string | undefined>
    /** Records the deposits it was paid, claiming nothing; answers whether the scan read all. */
    readHistory(): Promise<boolean>
    /** Lets go of the session: a running move stops before its next prompt. */
    stop(): void
  }
}

export interface SessionDeps {
  namespace: Namespace
  database: Database
  /** The page's: it outlives every session. */
  wallet: Resource<ObsidionWallet>
  /** The page's, over `wallet`. */
  contractService: Resource<ContractService>
  visible: ReadonlyStore<boolean>
  network: Network
  /** Keys the scan's cursor to a non-default node endpoint. */
  endpointScope: string | undefined
  catchUp: CatchUp
  teeSignerSource: TeeSignerSource
  operations: OperationStore
  /** When this tab became the active one: the interrupted-operations sweep ends what started before. */
  readonly activeSince: number
  withdrawalRails(): Promise<TrackerRails | null>
  /** Why the account's deposits wait for their sweeps; undefined while it cannot read L1. */
  sipaProcessingObserver?(
    deposits: ReadonlyStore<RecordSet<SipaDeposit>>,
  ): SipaProcessingObserver | undefined
  broadcasts: BroadcastDeps
  /** The unlocked master secret, or null while locked. */
  secretKey(): Promise<Fr | null | undefined>
  /** The L2 account whose registration holds funds in signup's custody, if any, over its stores. */
  custody(
    deposits: ReadonlyStore<RecordSet<SipaDeposit>>,
    withdrawals: Withdrawals["list"],
  ): ReadonlyStore<string | null>
  /** An account's session only. */
  signIn?: SignInDeps
}

/** The page's side of the broadcasts task: who sends each kind, and the one-proof gate. */
export type BroadcastDeps = Pick<
  SipaBroadcastsDeps<ObsidionWallet>,
  "executors" | "runExclusive" | "busy" | "describe"
> & {
  /** Fires when a proof the task waited on ends. */
  onIdle(listener: () => void): () => void
}

/** What the feed, the bell and the contact lists read, and the watchers that write from them. */
function views(
  db: Database,
  stores: { activity: Activity; withdrawals: Withdrawals; sipaDeposits: SipaDeposits },
  notifications: Notifications,
  processing: ReadonlyStore<ReadonlyMap<string, SipaProcessingState>>,
  milestones: Milestones,
  previousAccount: ReadonlyStore<string | undefined>,
) {
  const { activity, withdrawals, sipaDeposits } = stores
  const reads = activityReads(activity)
  const requests = createRequests({
    db,
    payments: derived([reads.paying, sipaDeposits.view] as const, (rows, sipa) => ({
      rows: rows.records,
      deposits: sipa.records,
      loaded: rows.loaded && sipa.loaded,
      failed: rows.failed || sipa.failed,
    })),
    legacyUnlisted,
  })
  const identity = walletIdentity()
  const base = feedBase(requests, withdrawals, sipaDeposits, processing)
  const rows = bellRows(activity, notifications, reads.open)
  const sources = notificationSources(base, rows, identity, milestones, previousAccount)
  // Home: the window, with every pending row, escrowed link and request payment.
  const homeRows = mergedRows([activity.view, reads.pending, reads.open, reads.paying])
  return {
    requests,
    identity,
    reads,
    base,
    homeRows,
    feed: feedSources(base, homeRows),
    contactActivity: contactActivity(activity, requests, withdrawals, sipaDeposits),
    registrations: registrationRecords(),
    bell: bell(sources, notifications),
    sources,
  }
}

const NO_BALANCES: BalanceSource = {
  load: async () => {},
  list: () => [],
  onListChanged: () => () => {},
}
const NOTHING_STORED = memoryStore({ value: undefined, loaded: true }).readonly
const NO_ROWS = memoryStore({ value: [], loaded: true }).readonly
const NOTHING_WAITS: ReadonlyStore<ReadonlyMap<string, SipaProcessingState>> = memoryStore(
  new Map(),
).readonly

/** Builds a session from its deps; `switchSession` makes one current. */
export function openSession(deps: SessionDeps) {
  const { namespace, wallet, contractService, signIn } = deps
  const ended = new AbortController()
  const db = deps.database.scoped(namespace.prefix, ended.signal)
  const activity = createActivity({ db })
  const withdrawals = createWithdrawals({ db })
  const sipaDeposits = createSipaDeposits({
    db,
    account: namespace.id !== null,
    legacy: {
      db: deps.database.scoped(WEB_STORAGE_PREFIX),
      scope: namespace.id,
      slots: deps.database.scoped(SIPA_SLOTS_PREFIX),
    },
  })
  let observer: SipaProcessingObserver | undefined
  const sipaProcessingObserver = () =>
    (observer ??= deps.sipaProcessingObserver?.(sipaDeposits.view))
  const notifications = createNotifications(db)
  const savedPreviousAccount = createSavedPreviousAccount(db)
  const milestones = createMilestones({ catchUp: deps.catchUp })
  const teeSigner = teeSignerResource(deps.teeSignerSource)
  const account: AccountResource | null = signIn
    ? accountResource({
        wallet,
        contractService,
        accounts: signIn.accounts,
        auth: signIn.auth,
        handoff: signIn.handoff,
      })
    : null
  const token: Resource<TokenService> | null =
    signIn && account
      ? tokenResource({ wallet, account, contractService, teeSigner, create: signIn.createToken })
      : null
  let balances: Balances | undefined
  const stops: Array<() => void> = []
  let built: ReturnType<typeof views> | undefined
  const open = () => {
    if (built) return built
    built = views(
      db,
      { activity, withdrawals, sipaDeposits },
      notifications,
      sipaProcessingObserver()?.states ?? NOTHING_WAITS,
      milestones,
      savedPreviousAccount.address,
    )
    stops.push(watchNotifications(built.sources, wallClock, notifications))
    if (signIn) {
      // The payer of each paid request becomes a full contact.
      stops.push(
        watchPayerApprovals({
          requests: built.requests,
          rows: derived([built.reads.paying], (rows) => rows.records),
          approve: (address) => signIn.contacts.approveAutoAdded(address),
        }),
      )
    }
    return built
  }
  if (signIn) open()
  /** An account's chain sync, its Savings and the background work over them. */
  const accountWork = (
    signIn: SignInDeps,
    account: Resource<ObsidionAccount>,
    token: Resource<TokenService>,
  ) => {
    const scan = transferScan({
      wallet,
      account,
      token,
      contractService,
      tag: () => open().identity.get().value?.handle,
      endpointScope: () => deps.endpointScope,
      visible: deps.visible,
      coordinator: ({ wallet, account, token, contractService }, readBalances) =>
        new WalletSyncCoordinator({
          source: createWalletSyncSource({
            readBalances,
            prepareToken: async () => void (await token.getTokenContract()),
            wallet,
            tokenAddress: token.metadata.address,
            accountAddress: account.getAddress().toString(),
            contractService,
          }),
          db,
          transactionStore: activity,
          // A fresh manifest: the contact cache never vouches for a sender.
          tags: createTagForwardResolver(resolveTagForCommit),
          contacts: createContactsByL2(signIn.contacts),
          token: token.metadata,
          balance: {
            store: signIn.balances,
            scope: balanceScope(deps.network, account.getCompleteAddress().toString()),
            tokenAddress: token.metadata.address,
          },
          // A pending row settles wherever it sits, even past the newest rows.
          transactions: mergedRows([activity.view, open().reads.pending]),
          withdrawals: withdrawals.list,
          milestones,
        }),
    })
    const savings = savingsResource(
      [wallet, account, token, contractService],
      (wallet, account, tokenService, contractService) =>
        openSavings({
          wallet,
          account,
          tokenService,
          network: deps.network,
          contractService,
          refreshBalance: () => scan.refreshBalance(),
        }),
    )
    const tasks = [
      scan.task,
      withdrawalRescan({ wallet, token }),
      savingsLookup({ wallet, account, scan, lookup: savingsRescanToken }),
      savingsMovesReplay({ wallet, account, token, savings }, milestones),
      oldVersionWithdrawalTask({
        wallet,
        records: oldVersionWithdrawalRecords(),
        settle: (id, wallet) =>
          settleOldVersionWithdrawal(id, (hash) => broadcastState(wallet, hash)),
      }),
      ...historicImports(wallet, signIn),
    ]
    const previous = signIn.previousAccount
    if (previous) {
      stops.push(() => previous.stop())
      tasks.push(
        previousAccountHistory({ wallet, account, read: () => previous.readHistory() }),
        previousAccountScan({
          wallet,
          account,
          token,
          contractService,
          previousAccount: () => previous.registeredAddress(),
          tag: () => open().identity.get().value?.handle,
          endpointScope: () => deps.endpointScope,
          scanner: ({ wallet, token, contractService }, address) =>
            new TransferEventScanner({
              source: createTransferEventSource({
                wallet,
                tokenAddress: token.metadata.address,
                accountAddress: address,
                contractService,
              }),
              db,
              transactionStore: activity,
              tags: createTagForwardResolver(resolveTagForCommit),
              contacts: createContactsByL2(signIn.contacts),
              token: token.metadata,
              // Its rows land live: the account's own scan holds the activity skeleton.
              catchUp: createCatchUp(),
            }),
          links: async ({ wallet, account, token, contractService }, address, signal) => {
            const masterSecret = await deps.secretKey()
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
              endpointScope: deps.endpointScope,
              signal,
              paylinkService: new PaylinkService(wallet, account, token, contractService),
              linkFor: (params) => `${location.origin}/link#${encodePaylinkInline(params)}`,
              store: activity,
              db,
              token: token.metadata,
            })
            return complete
          },
        }),
      )
    }
    return { scan, savings, tasks }
  }
  const work = signIn && account && token ? accountWork(signIn, account, token) : null
  const fundingStamps = createFundingStamps(sipaDeposits)
  const sipaKeys = account ? sipaKeysResource(wallet, account, deps.secretKey) : null
  const sipaDiscovery = sipaDiscoveryResource(wallet)
  const resolverDeployments = sipaKeys && resolverDeploymentsResource(sipaKeys)
  const wakeBroadcasts = () => void runtime.wake(broadcasts.task)
  const pipeline =
    work && account && token && sipaKeys && resolverDeployments
      ? sipaPipeline({
          store: sipaDeposits,
          db,
          wallet,
          keys: sipaKeys,
          discovery: sipaDiscovery,
          deployments: resolverDeployments,
          account,
          token,
          milestones,
          visible: deps.visible,
          catchUp: deps.catchUp,
          custody: deps.custody(sipaDeposits.view, withdrawals.list),
          stamps: fundingStamps,
          refreshBalance: () => work.scan.refreshBalance(),
          async republish(sipa, sinceBlock) {
            const at = Date.now()
            const reopened = await sipaDeposits.apply(sipa, {
              type: "broadcastRepublish",
              sinceBlock,
              at,
            })
            wakeBroadcasts()
            return !!reopened
          },
        })
      : null
  const sipaAddresses =
    sipaKeys &&
    createSipaAddresses({
      store: sipaDeposits,
      wallet,
      keys: sipaKeys,
      discovery: sipaDiscovery,
      wakeBroadcasts,
      wake: (task) => runtime.wake(task),
    })
  const { onIdle, ...broadcasting } = deps.broadcasts
  const broadcasts = sipaBroadcasts<ObsidionWallet>({
    ...broadcasting,
    wallet,
    store: sipaDeposits,
    operations: deps.operations,
    txState: broadcastState,
    scope: namespace.id,
  })
  const tasks = {
    withdrawalTracker: withdrawalTracker({
      wallet,
      store: withdrawals,
      rails: deps.withdrawalRails,
    }),
    transferScan: work?.scan.task ?? null,
    sipaBroadcasts: broadcasts.task,
    sipaCheck: pipeline?.check ?? null,
    sipaScan: pipeline?.scan ?? null,
    sipaClaim: pipeline?.claim ?? null,
  }
  const { operations } = deps
  // They need the page's wallet: demo mode has none, so they never run.
  const runtime = startRuntime(
    [
      tasks.withdrawalTracker,
      tasks.sipaBroadcasts,
      ...(pipeline ? [pipeline.check, pipeline.scan, pipeline.claim] : []),
      ...(sipaAddresses ? [sipaAddresses.pool] : []),
      reorg({
        wallet,
        activity,
        withdrawals,
        tracker: tasks.withdrawalTracker,
        onOutcome: (outcome) =>
          void bestEffort("unknown", recordReorgOutcome(notifications, outcome)),
      }),
      operationsSettle({ wallet, operations }),
      interruptedSweep({
        wallet,
        db,
        activity,
        withdrawals,
        operations,
        activeSince: () => deps.activeSince,
      }),
      ...(work?.tasks ?? []),
    ],
    { db, milestones, visible: deps.visible },
  )
  stops.push(onIdle(() => void runtime.wake(broadcasts.task)))
  return {
    namespace,
    get network() {
      return deps.network
    },
    /** The account's database: a scan cursor kept here saves with the rows. */
    db,
    activity,
    /** A visitor's withdrawals stay in the anonymous namespace when it signs in. */
    withdrawals,
    /** The account's SIPA deposits; a page with no account files none. */
    sipaDeposits,
    /** A rotated wallet's previous account as last found; the watcher saves it. */
    savedPreviousAccount,
    /** This page sends the address's broadcast itself: the task leaves it until released. */
    holdBroadcast(address: string) {
      const release = broadcasts.hold(address)
      return () => {
        release()
        void runtime.wake(broadcasts.task)
      }
    },
    /** The account's SIPA keys; null for a visitor. */
    sipaKeys,
    /** The PXE's SIPA discovery setup, built on first demand. */
    sipaDiscovery,
    /** The account's own deposit addresses; null for a visitor. */
    sipaAddresses,
    /** The SIPA pipeline's watch and last read, and its passes over a previous account. */
    sipaPipeline: pipeline,
    /** Sends `params` from the connected L1 wallet and stamps the transfer on its deposit. */
    fundDeposit(params: FundDepositParams) {
      const config = getConfig()
      return fundDeposit(params, {
        fundingStamps,
        wakeBroadcasts,
        tuple: () => getOxideTuple(config),
        publicClient: l1PublicClient(config),
        tokenMetadata: (token) => tokenMetadata(config, token),
        displayFacts: loadDepositDisplayFacts,
        balance: readL1DepositTokenBalance,
        l1Clients: getL1Clients,
        desktop: { active: isDesktopL1SubmitActive, submit: submitViaDesktopBridge },
      })
    },
    /** Why each deposit waits for its sweep; undefined while L1 cannot be read. */
    get sipaProcessingObserver() {
      return sipaProcessingObserver()
    },
    notifications,
    milestones,
    wallet,
    contractService,
    /** The withdrawal tracker and the reorg pass run in every session, a visitor's too; the scan in an account's. */
    tasks,
    wake: (task: Task) => runtime.wake(task),
    /** Null for a visitor. */
    account,
    /** Null for a visitor; built once a route that needs assets demands it. */
    token,
    teeSigner,
    /** Null for a visitor; its value is null without a sUSDS deployment. */
    savings: work?.savings ?? null,
    /** Main's balance: cached until the token is built, then live. */
    get balances() {
      return (balances ??= createBalances(
        signIn?.balances ?? NO_BALANCES,
        {
          network: deps.network,
          account: signIn?.accounts.current ?? NOTHING_STORED,
          tokens: signIn?.tokens.rows ?? NO_ROWS,
          activeToken: token
            ? derived([token], (s) =>
                s.status === "ready" ? s.value.tokenAddressOrNull?.toString() ?? null : null,
              )
            : memoryStore(null).readonly,
        },
        milestones.sync,
      ))
    },
    get requests() {
      return open().requests
    },
    get identity() {
      return open().identity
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
    /** This wallet's registrations, live and replaced. */
    get registrations() {
      return open().registrations
    },
    get bell() {
      return open().bell
    },
    /** Stops the session's tasks, watchers and resources; its namespace stops hearing commits. */
    close: () => {
      runtime.stop()
      milestones.stop()
      for (const stop of stops) stop()
      work?.scan.dispose()
      work?.savings.close()
      token?.close()
      account?.close()
      sipaKeys?.close()
      sipaDiscovery.close()
      resolverDeployments?.close()
      teeSigner.close()
      ended.abort()
    },
  }
}

export type Session = ReturnType<typeof openSession>

const current = memoryStore<Session | null>(null)
/** The first account this page served: no other account's stores open before it reloads. */
let pageAccount: string | undefined

/** The open session: null before boot opens one and once sign-out closes it. */
export const openedSession: ReadonlyStore<Session | null> = current.readonly

/** Whether the committed account is not the one this page served, so the page must reload. */
export function servesAnotherAccount(): boolean {
  const id = getActiveStorageId()
  return id !== null && pageAccount !== undefined && id !== pageAccount
}

/**
 * Makes the namespace's session current: at boot, on sign-in and from the demo seed. The same
 * namespace keeps the open session, which takes `handoff` as its account; an open account's session
 * stays until it closes. Another account's never opens on this page: its sign-in reloads first, and
 * reaching here instead is a bug.
 */
export function switchSession(namespace: Namespace, handoff?: ObsidionAccount): Session {
  const open = current.get()
  if (namespace.id !== null && (pageAccount ??= namespace.id) !== namespace.id) {
    console.error("[session] another account signed in on this page; it serves the first one")
    return open ?? switchSession(namespaceOf(null))
  }
  if (open && (open.namespace.id === namespace.id || open.namespace.id !== null)) {
    if (handoff) open.account?.handOff(handoff)
    return open
  }
  open?.close()
  const session = openSession(pageSessionDeps(namespace, handoff))
  current.set(session)
  return session
}

/** Gives the account a sign-in built to the committed account's session. */
export function handOffAccount(account: ObsidionAccount): void {
  switchSession(activeNamespace(), account)
}

/** Stops the open session's work for a page that is leaving; it stays current for the last render. */
export function stopSession(): void {
  current.get()?.close()
}

export function closeSession(): void {
  current.get()?.close()
  current.set(null)
}

/** Follows each saved change of the session pointers: a sign-in, or a rejected key's removal. */
export function followSavedSession(): void {
  const namespace = activeNamespace()
  if (namespace.id === null) closeSession()
  switchSession(namespace)
}

function opened(open: Session | null): Session {
  if (!open) throw new WalletError("unknown", "no session is open")
  return open
}

export const session = (): Session => opened(current.get())

export const useSession = (): Session => opened(useStore(current.readonly))

/** Starts the session's token and TEE signer once `ready`; they stay up for the session. */
export function useAssetDemand(ready: boolean): void {
  const { token, teeSigner } = useSession()
  useEffect(() => {
    if (!ready) return
    token?.demand()
    teeSigner.demand()
  }, [ready, token, teeSigner])
}
