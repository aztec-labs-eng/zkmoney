// The account's deposits: front-core's SIPA check, scan and claim Tasks over the account's keys,
// and whether the balance holds every deposit they stored.
import type { Fr } from "@aztec-labs/foundation/curves/bn254"
import {
  derived,
  fixed,
  memoryStore,
  openSipaKeys,
  resolverDeployments,
  sipaPipeline,
  type CatchUp,
  type Database,
  type KeyedService,
  type Milestones,
  type QueryFactory,
  type ReadonlyStore,
  type RecordSet,
  type Service,
  type SipaDeposit,
  type SipaDeposits,
  type SipaDiscovery,
  type SipaPipelinePage,
  type Task,
} from "@obsidion/front-core"
import type { ObsidionAccount, ObsidionWallet, TokenService } from "@obsidion/sdk"

/** How far the account's deposits are stored in the PXE. */
export interface DepositReplay {
  /** The last claim run stored every deposit the chain holds, and none waits on L2. */
  stored: boolean
  /** When a run last stored a deposit, ms epoch. */
  storedAt?: number
}

export interface AccountSipa {
  /** The check, scan and claim Tasks, which the page runs from sign-in. */
  tasks: readonly Task[]
  replay: ReadonlyStore<DepositReplay>
}

/** A sweep the PXE does not hold yet: its message is not on L2, or its claim failed. */
const unclaimed = (record: SipaDeposit) => {
  const claimed = new Set(record.claimedInboxIndexes ?? [])
  return (record.pendingSweeps ?? []).some(
    (sweep) => !sweep.spent && !claimed.has(sweep.inboxIndex),
  )
}

/**
 * Follows the claim runs: one that stores a deposit reads the balance again, a clean one marks
 * `depositsReplayed`, and the runs that start failing report it.
 */
export function depositReplay(deps: {
  milestones: Pick<Milestones, "mark" | "progress">
  /** Reads the balance after a claim landed. */
  refreshBalance(): Promise<void>
  records: ReadonlyStore<RecordSet<SipaDeposit>>
  now(): number
}) {
  const runs = memoryStore<DepositReplay>({ stored: false })
  return {
    milestones: {
      progress: deps.milestones.progress,
      mark(milestone: Parameters<Milestones["mark"]>[0]) {
        if (milestone === "depositsReplayed") runs.set({ ...runs.get(), stored: true })
        deps.milestones.mark(milestone)
      },
    },
    async refreshBalance() {
      // The run may store more, and the figure predates this one until a later read lands.
      runs.set({ stored: false, storedAt: deps.now() })
      await deps.refreshBalance()
    },
    syncFailed() {
      runs.set({ ...runs.get(), stored: false })
    },
    replay: derived(
      [runs, deps.records],
      ({ stored, storedAt }, view): DepositReplay => ({
        stored: stored && view.loaded && !view.records.some(unclaimed),
        ...(storedAt !== undefined && { storedAt }),
      }),
    ),
  }
}

export interface AccountSipaDeps {
  page: SipaPipelinePage
  wallet: Service<ObsidionWallet>
  /** Registered before the account's first balance read. */
  discovery: KeyedService<[], SipaDiscovery>
  account: ObsidionAccount
  msk: Fr
  /** Main's token. */
  token: TokenService
  /** The token a sweep settled on, which can be another than Main's. */
  tokenFor(l2Token: string): Promise<TokenService>
  query: QueryFactory
  store: SipaDeposits
  db: Database
  milestones: Milestones
  catchUp: CatchUp
  visible: ReadonlyStore<boolean>
  /** Reads Main's balance alone at a fresh anchor, and stores it. */
  refreshBalance(): Promise<void>
  now(): number
}

/** The web wallet's SIPA Tasks over the account, without the parts that register a name or upgrade. */
export function openAccountSipa(deps: AccountSipaDeps): AccountSipa {
  const { page, store } = deps
  const account = fixed("account", deps.account)
  const replay = depositReplay({
    milestones: deps.milestones,
    refreshBalance: deps.refreshBalance,
    records: store.view,
    now: deps.now,
  })
  const { check, scan, claim } = sipaPipeline({
    store,
    // The app registers no name, so none of its addresses is priced as a registration.
    registrationScheduleFor: () => undefined,
    tokenServiceFor: (_, l2Token) => deps.tokenFor(l2Token),
    // The app sends no analytics.
    reports: { syncFailed: replay.syncFailed, swept() {} },
    db: deps.db,
    wallet: deps.wallet,
    keys: openSipaKeys(page, deps.wallet, account, () => Promise.resolve(deps.msk)),
    discovery: () => deps.discovery(),
    deployments: resolverDeployments(deps.query, page),
    account,
    token: fixed("token", deps.token),
    milestones: replay.milestones,
    visible: deps.visible,
    catchUp: deps.catchUp,
    custody: memoryStore(false),
    refreshBalance: replay.refreshBalance,
    // The page runs no broadcasts yet: an address a scan owes one waits until a wallet publishes it.
    wakeBroadcasts() {},
    upgrades: { directBatches: () => Promise.resolve([]) },
    page,
  })
  return { tasks: [check, scan, claim], replay: replay.replay }
}
