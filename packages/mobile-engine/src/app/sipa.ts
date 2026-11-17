// The account's deposits: front-core's SIPA Tasks over the account's keys, whether the balance
// holds every deposit they stored, the address a deposit screen holds, and the broadcasts that
// publish the account's addresses.
import type { Fr } from "@aztec-labs/foundation/curves/bn254"
import { bestEffort, WalletError } from "@obsidion/core/errors"
import {
  broadcastState,
  createSipaAddresses,
  derived,
  fixed,
  memoryStore,
  openDepositHandOutFlow,
  openSipaKeys,
  registeredOxideToken,
  RegistrationPendingError,
  resolverDeployments,
  sipaPipeline,
  slotBroadcastExecutor,
  type CatchUp,
  type ChainFacts,
  type Database,
  type KeyedService,
  type Milestones,
  type Operations,
  type Prover,
  type QueryFactory,
  type ReadonlyStore,
  type RecordSet,
  type Service,
  type SipaDeposit,
  type SipaDeposits,
  type ShownAddress,
  type SipaAddresses,
  type SipaDiscovery,
  type SipaPipelinePage,
  type SubscriptionChecks,
  type Task,
} from "@obsidion/front-core"
import type {
  ClaimSponsorContext,
  ContractService,
  ObsidionAccount,
  ObsidionWallet,
  TokenService,
} from "@obsidion/sdk"
import {
  openAccountBroadcasts,
  registrationDeps,
  type AccountBroadcasts,
  type RegistrationChain,
  type RegistrationPorts,
} from "./broadcasts"

/** How far the account's deposits are stored in the PXE. */
export interface DepositReplay {
  /** The last claim run stored every deposit the chain holds, and none waits on L2. */
  stored: boolean
  /** When a run last stored a deposit, ms epoch. */
  storedAt?: number
}

/** The address a deposit screen was given, as the account holds it. */
export interface HeldAddressState {
  address?: ShownAddress
  handingOut: boolean
  /** Refused while too many shown addresses still publish. */
  capped: boolean
  /** Why the last hand-out failed. */
  failure?: unknown
}

export interface HeldAddress {
  state: ReadonlyStore<HeldAddressState>
  /** Hands out an address, or keeps the one held. */
  handOut(): Promise<void>
  /** Lets the held address go: the next hand-out gives a new one. */
  drop(): Promise<void>
}

/** The account's reads of its addresses on Ethereum, for a screen that watches one. */
export interface AddressWatch {
  /** When a pass last read the chain, ms epoch. While subscribed, the addresses are read every few seconds. */
  observedAt: ReadonlyStore<number | undefined>
  /** Reads the addresses now. Settles once the read lands or fails, and never rejects. */
  check(): Promise<void>
}

export interface AccountSipa {
  /** The check, scan, claim and pool Tasks, which the page runs from sign-in. */
  tasks: readonly Task[]
  replay: ReadonlyStore<DepositReplay>
  address: HeldAddress
  /** The account's deposit records, each address's broadcast among them. */
  records: ReadonlyStore<RecordSet<SipaDeposit>>
  /** What publishes the account's addresses: its Task is among `tasks`. */
  broadcasts: Omit<AccountBroadcasts, "task">
  watch: AddressWatch
}

/** Where the account keeps the address a screen holds, so a relaunch shows it again. */
const HELD_KEY = "deposit/heldAddress"

/** Each call returns the ms since the call before it, the first since `lap` ran. */
const lapper = (now: () => number) => () => {
  let last = now()
  return () => {
    const at = now()
    const ms = at - last
    last = at
    return ms
  }
}

/**
 * Front-core's hand-out flow over the account's addresses, with the held address kept in `db`. A
 * capped hand-out runs again once an address lands, while no screen dropped it.
 */
export function openHeldAddress(deps: {
  db: Pick<Database, "get" | "write">
  records: ReadonlyStore<RecordSet<SipaDeposit>>
  addresses: Pick<SipaAddresses, "depositAddress">
  /** The name an address pays. Without one the account hands out nothing. */
  tag?: string
  account: string
  now(): number
}): HeldAddress {
  const asked = memoryStore(false)
  const failure = memoryStore<unknown>(undefined)
  const flow = openDepositHandOutFlow(
    () => ({
      handle: deps.tag,
      account: deps.account,
      addresses: deps.addresses,
      sheetOpen: asked.get(),
    }),
    deps.records,
    {
      lap: lapper(deps.now),
      resolveStarted() {},
      resolveSucceeded() {},
      resolveFailed: (e) => failure.set(e),
      stage() {},
      published() {},
      publishFailed() {},
    },
  )
  // The flow lives as long as the account: a page opens one.
  flow.start(new AbortController().signal)
  let kept: string | undefined
  const keep = () => {
    const held = flow.state.get().address
    const next =
      held && JSON.stringify({ address: held.address, name: held.name, source: held.source })
    if (next === kept) return
    kept = next
    void bestEffort(
      "unknown",
      deps.db.write(async (w) => (next ? w.put(HELD_KEY, next) : w.remove(HELD_KEY))),
    )
  }
  const loaded = deps.db.get(HELD_KEY).then(
    (saved) => {
      kept = saved
      if (saved) flow.show(JSON.parse(saved) as ShownAddress)
      flow.state.subscribe(keep)
    },
    (e: unknown) => {
      flow.state.subscribe(keep)
      throw e
    },
  )
  return {
    state: derived(
      [flow.state, failure],
      (held, why): HeldAddressState => ({
        ...(held.address && { address: held.address }),
        handingOut: !!held.running,
        capped: held.capped,
        ...(held.failed && { failure: why }),
      }),
    ),
    async handOut() {
      if (!deps.tag) throw new WalletError("invariant", "the account has no name to pay")
      await loaded
      asked.set(true)
      await flow.handOut()
    },
    async drop() {
      await loaded
      asked.set(false)
      flow.drop()
    },
  }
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
  /** The name the account's addresses pay. */
  tag?: string
  /** Runs a Task of the page's now. */
  wake(task: Task): Promise<void>
  /** The tables of the SIPA sets the deployment has since retired, and the fee token's bridge. */
  chain: Pick<ChainFacts, "sipaDeploymentTable" | "feeTokenBridgeTuple">
  contracts: Service<ContractService>
  operations: Operations
  /** The page's one prover: a broadcast proves after the user's own transaction. */
  prover: Prover
  /** The registered rail's ClaimFPC for the account's batches, as its payments use. */
  sponsor(): Promise<ClaimSponsorContext>
  /** What a registration's broadcast reads to ride its rail. */
  rail: RegistrationChain["rail"]
  subscriptionChecks: Pick<SubscriptionChecks, "landed">
  registration?: RegistrationPorts
  now(): number
}

/** The web wallet's SIPA Tasks over the account, without the parts that upgrade or rotate a passkey. */
export function openAccountSipa(deps: AccountSipaDeps): AccountSipa {
  const { page, store } = deps
  const account = fixed("account", deps.account)
  const keys = openSipaKeys(page, deps.wallet, account, () => Promise.resolve(deps.msk))
  const recipient = deps.account.getAddress().toString()
  const broadcastPage = {
    ...page,
    chain: {
      ...page.chain,
      sipaDeploymentTable: deps.chain.sipaDeploymentTable,
      feeTokenBridgeTuple: deps.chain.feeTokenBridgeTuple,
    },
  }
  const broadcasts = openAccountBroadcasts({
    wallet: deps.wallet,
    db: deps.db,
    store,
    operations: deps.operations,
    prover: deps.prover,
    slot: (wallet) =>
      slotBroadcastExecutor({
        wallet,
        page: broadcastPage,
        sipaDeposits: store,
        sipaKeys: keys,
        sipaDiscovery: () => deps.discovery(),
        // The app rotates no backup passkey, so no rotation moves the balance.
        backupRotations: null,
        contractService: deps.contracts,
        sponsor: () => deps.sponsor(),
        oxideToken: (contractService, l2Token) =>
          registeredOxideToken(wallet, contractService, l2Token),
        subscriptionChecks: deps.subscriptionChecks,
        // The app tops up no ClaimFPC, as its payments do not.
        oweFpcRefuel() {},
        now: deps.now,
      }),
    ...(deps.registration && {
      registration: registrationDeps(deps.registration, {
        store,
        page: broadcastPage,
        contracts: deps.contracts,
        rail: deps.rail,
      }),
    }),
    txState: broadcastState,
    wake: deps.wake,
    now: deps.now,
  })
  const addresses = createSipaAddresses({
    page,
    store,
    wallet: deps.wallet,
    keys,
    discovery: () => deps.discovery(),
    // The pool's addresses are this account's.
    identity: memoryStore({
      loaded: true,
      failed: false,
      value: { address: recipient, claimedAt: 0, ...(deps.tag && { handle: deps.tag }) },
    }),
    registrationPending: () => new RegistrationPendingError({ pending: "message" }),
    wakeBroadcasts: () => broadcasts.wake(),
    wake: deps.wake,
  })
  const replay = depositReplay({
    milestones: deps.milestones,
    refreshBalance: deps.refreshBalance,
    records: store.view,
    now: deps.now,
  })
  const pipeline = sipaPipeline({
    store,
    // The app registers no name, so none of its addresses is priced as a registration.
    registrationScheduleFor: () => undefined,
    tokenServiceFor: (_, l2Token) => deps.tokenFor(l2Token),
    // The app sends no analytics.
    reports: { syncFailed: replay.syncFailed, swept() {} },
    db: deps.db,
    wallet: deps.wallet,
    keys,
    discovery: () => deps.discovery(),
    deployments: resolverDeployments(deps.query, page),
    account,
    token: fixed("token", deps.token),
    milestones: replay.milestones,
    visible: deps.visible,
    catchUp: deps.catchUp,
    custody: memoryStore(false),
    refreshBalance: replay.refreshBalance,
    wakeBroadcasts: () => broadcasts.wake(),
    upgrades: { directBatches: () => Promise.resolve([]) },
    page,
  })
  const { check, scan, claim, observedAt } = pipeline
  const { task, ...publishing } = broadcasts
  return {
    tasks: [check, scan, claim, addresses.pool, task],
    replay: replay.replay,
    address: openHeldAddress({
      db: deps.db,
      records: store.view,
      addresses,
      ...(deps.tag && { tag: deps.tag }),
      account: recipient,
      now: deps.now,
    }),
    records: store.view,
    broadcasts: publishing,
    watch: { observedAt, check: () => deps.wake(check) },
  }
}
