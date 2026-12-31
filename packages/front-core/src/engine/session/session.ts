/**
 * A Session: the stores, services and Tasks of one namespace, a visitor's or an account's, over the
 * Page every session shares. A front opens it with its deps and holds the current one; each feature
 * declares what it builds over the core in `SessionParts` and `SessionTasks`, and so does the front
 * for the parts only it has.
 */
import { WalletError } from "@obsidion/core/errors"
import type {
  AlphaAuthService,
  ContractService,
  Network,
  ObsidionAccount,
  ObsidionWallet,
  Token,
  TokenService,
} from "@obsidion/sdk"
import type { OldVersionWithdrawal } from "../../core/migration/OldVersionWithdrawalStorage"
import type { UpgradeActivity } from "../../core/migration/upgradeActivity"
import type { ChainReads } from "../../oxide/chainReads"
import type { SipaProcessingObserver } from "../../oxide/sipaProcessingObserver"
import type { TeeSignerSource } from "../../tee/teeSignerSource"
import { createAccountRecord, openAccount, type AccountService } from "../account/account"
import { createIdentity } from "../account/identity"
import { createNameClaims } from "../account/nameClaims"
import { createSavedPreviousAccount } from "../account/savedPreviousAccount"
import { createRotationMarks } from "../account/rotationMarks"
import { createBackupFunnel } from "../backup/backupFunnel"
import {
  createBackupRotations,
  unreadableRow,
  type UnreadableRotationRow,
} from "../backup/backupRotations"
import { createBalanceStore, createBalances, type Balances } from "../balances/balances"
import { retiredMovesHolding } from "../balances/holdings"
import { createContacts } from "../contacts/contacts"
import { createBridgeIns } from "../deposits/bridgeIns"
import { createSipaDeposits, type SipaDeposit } from "../deposits/sipaDeposits"
import { createXmtpCursors } from "../messaging/xmtpCursors"
import { createXmtpInbox } from "../messaging/xmtpInbox"
import { createMoveStore } from "../moves/moves"
import type { SavingsMoveTimings } from "../moves/savingsMoveTiming"
import { createTermsAcceptances } from "../terms/termsAcceptances"
import { bestEffort } from "../errors"
import { createNotifications } from "../notifications/notifications"
import { createBugReports } from "../bugReports/bugReports"
import { createOperations, operationIndex } from "../operations/operations"
import type { Leaving, Page } from "../page/page"
import { createPaylinks } from "../paylinks/paylinks"
import type { PendingRegistrationRecord } from "../registration/registrationRecord"
import type { RegistrationChange } from "../registration/registrationTransition"
import { createRegistrations } from "../registration/registrations"
import { createUnresolvedSends } from "../registration/unresolvedSends"
import { createMilestones } from "../runtime/milestones"
import { startRuntime, type Runtime, type Task } from "../runtime/runtime"
import type { Service } from "../runtime/service"
import { openTeeSigner, openToken } from "../runtime/token"
import type { CatchUp } from "../store/catchUp"
import type { Database } from "../store/database"
import { loadRecords, type RecordSet } from "../store/persistentStore"
import type { Loaded } from "../store/recordSource"
import { derived, memoryStore, type ReadonlyStore, type Store } from "../store/store"
import { createOwedClaims } from "../transfers/owedClaims"
import { createReceiveCodes } from "../transfers/receiveCodes"
import { createPayDetails } from "../payDetails/payDetails"
import { createSplits } from "../splits/splits"
import { createReceiveVisits } from "../transfers/receiveVisit"
import { createTransfers } from "../transfers/transfers"
import { createBurnDurations } from "../withdrawals/burnDurations"
import { createWithdrawFunnel } from "../withdrawals/withdrawFunnel"
import { withdrawalTracker, type TrackerRails } from "../withdrawals/withdrawalTracker"
import { createWithdrawals, type Withdrawals } from "../withdrawals/withdrawals"

/** `id` is null for the namespace a page with no account writes under. */
export type Namespace = { readonly id: string | null; readonly prefix: string }

/** What an account's session reads beside what every session does. */
export interface SignInDeps {
  storageId: string
  auth(wallet: ObsidionWallet): AlphaAuthService
  createToken(wallet: ObsidionWallet, account: ObsidionAccount): Promise<TokenService>
  /** The account a sign-in just built: the unlock returns it. */
  handoff?: ObsidionAccount
  /** Hears a saved backup rotation that fails its check: telemetry's source. */
  backupRotationUnreadable?(row: UnreadableRotationRow): void
}

/** What the session's core reads of its page; the front's `SessionParts.page` holds more. */
export interface CorePage extends Pick<Page, "now" | "pace"> {
  config: {
    network: Network
    holdings: readonly string[] | undefined
    /** The investing assets the wallet shows, in order. */
    invest: readonly string[] | undefined
  }
  /** The timing every Savings move shares. */
  savingsMoveTiming: SavingsMoveTimings
  /** The clock the Savings figure ticks on while it shows. */
  savingsEstimateClock: ReadonlyStore<number>
  chain: Pick<ChainReads, "holdings" | "savingsPrices" | "spotHoldings" | "spotAssets"> & {
    /** The withdrawal tracker's L1 readers; null where the pinned tuple has no withdrawal rails. */
    withdrawalRails(): Service<TrackerRails | null>
  }
}

export interface SessionDeps {
  namespace: Namespace
  /** The page's, as are `leaving` and `visible`. */
  database: Database
  leaving: Store<Leaving>
  /** The page's: it outlives every session. */
  wallet: Service<ObsidionWallet>
  /** The page's, over `wallet`. */
  contractService: Service<ContractService>
  visible: ReadonlyStore<boolean>
  /** While true, the session's background tasks start no run, as `RuntimeDeps.held` describes. */
  held?: ReadonlyStore<boolean>
  catchUp: CatchUp
  teeSignerSource: TeeSignerSource
  /** Milliseconds since the page loaded: the boot's milestones and the runtime read it. */
  sinceLoad(): number
  /** Where older builds kept the account's operations and SIPA slots: the stores migrate them. */
  storagePrefixes: { root: string; sipaSlots: string }
  /** The account's address as the host recorded it, if it entered this namespace; else undefined. */
  openedAddress(): string | undefined
  /** Why the account's deposits wait for their sweeps; undefined while it cannot read L1. */
  sipaProcessingObserver?(
    deposits: ReadonlyStore<RecordSet<SipaDeposit>>,
  ): SipaProcessingObserver | undefined
  /** Whether a registration holds funds in signup's custody, over its stores. */
  custody(
    registrations: ReadonlyStore<RecordSet<PendingRegistrationRecord>>,
    deposits: ReadonlyStore<RecordSet<SipaDeposit>>,
    withdrawals: Withdrawals["list"],
  ): ReadonlyStore<boolean>
  /** Hears the registration changes the store committed: the funnel's source. */
  registrationCommitted?(changes: readonly RegistrationChange[]): void
  /** An account's session only. */
  signIn?: SignInDeps
  /** The rollup migration's page-wide stores (ZKM-1625): upgrade runs and old-version withdrawals. */
  rollup: {
    upgrades: UpgradeActivity
    oldVersionWithdrawals(): ReadonlyStore<Loaded<OldVersionWithdrawal>>
  }
  /** The tasks and parts the features and the front build over the session's core. */
  features(core: SessionCore): SessionFeatures
  /** What every session of the page shares. */
  page: SessionPage
}

/**
 * What a session holds beside its core: the front's page (`page`), and the parts the features and
 * the front build. Each feature, and the front for the parts only it has, declares the members it
 * builds, by declaration merging, so the engine names no feature.
 */
export interface SessionParts {}
type SessionPage = SessionParts extends { page: infer P extends CorePage } ? P : CorePage

/** The session's Tasks a caller wakes by name: each feature declares its own. */
export interface SessionTasks {
  withdrawalTracker: Task
  /** The core wakes it when a registration record opens, or its address shows its first funds. */
  registrationDetection: Task
}

/** What a session's front builds over its core. */
export interface SessionFeatures {
  tasks: readonly Task[]
  named: Omit<SessionTasks, "withdrawalTracker">
  /** Each part the session holds, or a getter that builds it on its first read. */
  parts: Omit<SessionParts, "page">
  /** Called with the built session once its runtime runs `tasks`. */
  started(session: Session): void
  close(): void
}

const NO_RECORDS: ReadonlyStore<RecordSet<never>> = memoryStore({
  records: [],
  loaded: true,
  failed: false,
}).readonly
const NOTHING_STORED = memoryStore({ value: undefined, loaded: true }).readonly

/**
 * What a session builds before the features: its stores, services and milestones. `detect`
 * wakes registration detection: a record opened, or its address showed its first funds.
 */
function openCore(deps: SessionDeps, wake: Runtime["wake"], detect: () => void) {
  const { namespace, wallet, contractService, signIn } = deps
  const { now } = deps.page
  const ended = new AbortController()
  const db = deps.database.scoped(namespace.prefix, ended.signal)
  // First, so their opens queue before the other stores' migrations: the balance is read first.
  const balanceStore = signIn ? createBalanceStore({ db, now }) : null
  const withdrawals = createWithdrawals({ db, now })
  const bridgeIns = createBridgeIns({ db })
  const sipaDeposits = createSipaDeposits({
    db,
    now,
    account: namespace.id !== null,
    funded: detect,
    legacy: {
      db: deps.database.scoped(deps.storagePrefixes.root),
      scope: namespace.id,
      slots: deps.database.scoped(deps.storagePrefixes.sipaSlots),
    },
  })
  const registrations = createRegistrations({
    db,
    now,
    legacy: deps.database,
    deposits: sipaDeposits,
    account: namespace.id !== null,
    committed(changes) {
      deps.registrationCommitted?.(changes)
      if (changes.some(({ first }) => first.includes("startTime"))) detect()
    },
  })
  const nameClaims = createNameClaims({ db })
  const transfers = createTransfers({ db, now })
  const operations = createOperations({
    db,
    now,
    legacy: { db: deps.database.scoped(deps.storagePrefixes.root), scope: namespace.id },
    transfers,
  })
  const opened = deps.openedAddress
  const identity = createIdentity({ db, legacy: deps.database, opened })
  const unresolvedSends = createUnresolvedSends({
    page: deps.database,
    namespace: namespace.prefix,
    // Older builds kept the hold under the page's root, by network and account.
    legacyKey: () => {
      const address = opened()?.toLowerCase()
      return address && `webwallet.deposit.unresolved-send.${deps.page.config.network}.${address}`
    },
  })
  let observer: SipaProcessingObserver | undefined
  /** Set once a route that needs the token and the TEE signer opens: both build after it. */
  const assetsWanted = memoryStore(false)
  const teeSigner = openTeeSigner(deps.teeSignerSource, assetsWanted.readonly)
  const accountRecord = signIn ? createAccountRecord({ db, now }) : null
  const contacts = signIn ? createContacts({ db, now }) : null
  const report = signIn?.backupRotationUnreadable
  const backupRotations = signIn
    ? createBackupRotations({
        db,
        after: Promise.all([withdrawals.ready, operations.ready]),
        ...(report && {
          // The row's latest funding is joined to its Operation once the Operations load.
          onUnreadable: (read) =>
            void bestEffort(
              "unknown",
              (async () => {
                const records = await bestEffort("unknown", loadRecords(operations.view))
                report(unreadableRow(read, records && operationIndex(records)))
              })(),
            ),
        }),
      })
    : null
  const backupFunnel = signIn ? createBackupFunnel({ db }) : null
  const moves = createMoveStore(db, {
    withdrawals: withdrawals.ready,
    holding: async () =>
      retiredMovesHolding(await deps.page.chain.holdings.read(), deps.page.config.holdings),
  })
  const receiveCodes = signIn ? createReceiveCodes({ db, legacy: deps.database }) : null
  const receiveVisits = signIn ? createReceiveVisits() : null
  const payDetails = signIn ? createPayDetails({ db }) : null
  const splits = signIn ? createSplits({ db }) : null
  const xmtpCursors = signIn ? createXmtpCursors({ db }) : null
  const xmtpInbox = signIn ? createXmtpInbox({ db }) : null
  const account: AccountService | null =
    signIn && accountRecord
      ? openAccount({
          wallet,
          contractService,
          accounts: accountRecord,
          auth: signIn.auth,
          handoff: signIn.handoff,
        })
      : null
  const token: Service<TokenService> | null =
    signIn && account
      ? openToken({
          wallet,
          account,
          contractService,
          teeSigner,
          when: assetsWanted.readonly,
          create: (wallet, account) => signIn.createToken(wallet, account),
        })
      : null
  const stores = {
    transfers,
    operations,
    paylinks: createPaylinks({ db, transfers }),
    withdrawals,
    bridgeIns,
    sipaDeposits,
    registrations,
    nameClaims,
    identity,
    unresolvedSends,
    notifications: createNotifications({ db, now }),
    bugReports: createBugReports({ db, now }),
    savedPreviousAccount: createSavedPreviousAccount({ db, operations }),
    rotationMarks: createRotationMarks({ db }),
    accountRecord,
    contacts,
    backupRotations,
    backupFunnel,
    moves,
    receiveCodes,
    receiveVisits,
    payDetails,
    splits,
    xmtpCursors,
    xmtpInbox,
    owedClaims: createOwedClaims({ db }),
    withdrawFunnel: createWithdrawFunnel({ db }),
    burnDurations: createBurnDurations({ db }),
    termsAcceptances: createTermsAcceptances({ db }),
    balanceStore,
  }
  return {
    ...stores,
    stores,
    deps,
    ended,
    db,
    wallet,
    contractService,
    /** Why each deposit waits for its sweep; undefined while L1 cannot be read. */
    sipaProcessingObserver: () => (observer ??= deps.sipaProcessingObserver?.(sipaDeposits.view)),
    milestones: createMilestones({ catchUp: deps.catchUp, sinceLoad: deps.sinceLoad }),
    teeSigner,
    assetsWanted,
    rollup: deps.rollup,
    account,
    token,
    page: deps.page,
    withdrawalTracker: withdrawalTracker({
      wallet,
      store: withdrawals,
      operations,
      rails: () => deps.page.chain.withdrawalRails().ready(),
      now,
    }),
    wake,
  }
}

/** What the features build over: the session's stores, services and milestones. */
export type SessionCore = ReturnType<typeof openCore>

/** The session's stores by name: a front mirrors them without knowing any feature. */
export type SessionStores = SessionCore["stores"]

/**
 * An open session: its stores, services and tasks, and the parts built over them, which each
 * feature, and the front for the parts only it has, declares in `SessionParts`. Deps a task builds
 * take a `Pick` of it, which the core it is built over satisfies.
 */
export interface Session
  extends Omit<SessionCore, "deps" | "ended" | "rollup" | "sipaProcessingObserver">,
    Pick<SessionDeps, "namespace" | "database" | "leaving">,
    SessionParts {
  readonly network: Network
  readonly sipaProcessingObserver: SipaProcessingObserver | undefined
  tasks: SessionTasks
  readonly balances: Balances
  readonly mainToken: ReadonlyStore<Token | null>
  close(): void
}

/** Builds a session from its deps; the front's holder makes one current. */
export function openSession(deps: SessionDeps): Session {
  const { namespace, wallet, contractService } = deps
  const core = openCore(
    deps,
    (task) => runtime.wake(task),
    () => void runtime.wake(tasks.registrationDetection),
  )
  const { db, transfers, paylinks, withdrawals, sipaDeposits, notifications, milestones } = core
  const { teeSigner, accountRecord, account, token, withdrawalTracker: tracker } = core
  const activeToken = token
    ? derived([token], (s) =>
        s.status === "ready" ? s.value.tokenAddressOrNull?.toString() ?? null : null,
      )
    : memoryStore(null).readonly
  let balances: Balances | undefined
  const features = deps.features(core)
  const tasks = { withdrawalTracker: tracker, ...features.named }
  const runtime = startRuntime([tracker, ...features.tasks], {
    db,
    milestones,
    visible: deps.visible,
    held: deps.held,
    pace: deps.page.pace,
    now: deps.page.now,
    sinceLoad: deps.sinceLoad,
  })
  const session = {
    namespace,
    page: deps.page,
    /** The page's database, every namespace's. */
    database: deps.database,
    leaving: deps.leaving,
    get network() {
      return deps.page.config.network
    },
    /** The account's database: a scan cursor kept here saves with the rows. */
    db,
    /** The session's stores by name, each also a member of its own. */
    stores: core.stores,
    transfers,
    /** This namespace's user transactions. */
    operations: core.operations,
    /** The links this account made. */
    paylinks,
    /** A visitor's withdrawals stay in the anonymous namespace when it signs in. */
    withdrawals,
    /** Bridge-ins from other chains; the tracker follows them in every session. */
    bridgeIns: core.bridgeIns,
    /** The account's SIPA deposits; a page with no account files none. */
    sipaDeposits,
    /** The account's registrations, live and replaced; a page with no account files none. */
    registrations: core.registrations,
    /** The account's NameClaim artifacts. */
    nameClaims: core.nameClaims,
    /** The account's desktop deposit approved with no known hash, if one is held. */
    unresolvedSends: core.unresolvedSends,
    /** The account this namespace entered; the first render reads it loaded. */
    identity: core.identity,
    /** A rotated wallet's previous account as last found; the watcher saves it. */
    savedPreviousAccount: core.savedPreviousAccount,
    /** The accounts a passkey rotation moved the identity onto here, each with the one it left. */
    rotationMarks: core.rotationMarks,
    /** The bug reports this device sent, and which the team fixed. */
    bugReports: core.bugReports,
    /** Why each deposit waits for its sweep; undefined while L1 cannot be read. */
    get sipaProcessingObserver() {
      return core.sipaProcessingObserver()
    },
    notifications,
    milestones,
    wallet,
    contractService,
    /** The withdrawal tracker and the reorg pass run in every session, a visitor's too; the scan in an account's. */
    tasks: tasks satisfies SessionTasks,
    withdrawalTracker: tracker,
    wake: (task: Task) => runtime.wake(task),
    /** The signed-in account's record; null for a visitor. */
    accountRecord,
    /** The account's contact book; a visitor has none. */
    contacts: core.contacts,
    /** The account's pending backup passkey rotations; a visitor has none. */
    backupRotations: core.backupRotations,
    /** The backup passkey funnel steps already reported; a visitor has none. */
    backupFunnel: core.backupFunnel,
    /** The account's holding moves; a visitor's stays empty. */
    moves: core.moves,
    /** The account's Receive codes; a visitor has none. */
    receiveCodes: core.receiveCodes,
    /** Receive's showing now: its code and whether it was paid; a visitor has none. */
    receiveVisits: core.receiveVisits,
    /** The account's other ways to get paid; a visitor has none. */
    payDetails: core.payDetails,
    /** The account's split bills; a visitor has none. */
    splits: core.splits,
    /** The account's inbox cursors; a visitor has none. */
    xmtpCursors: core.xmtpCursors,
    /** The account's XMTP inboxes on this device; a visitor has none. */
    xmtpInbox: core.xmtpInbox,
    /** Link claims' `claimed` events still to send. */
    owedClaims: core.owedClaims,
    /** The withdraw funnel phases already reported. */
    withdrawFunnel: core.withdrawFunnel,
    /** How long this device's recent burns took to mine. */
    burnDurations: core.burnDurations,
    /** The third-party terms this account accepted: Savings vaults' and Across's. */
    termsAcceptances: core.termsAcceptances,
    /** The account's last balance reads; a visitor has none. */
    balanceStore: core.balanceStore,
    /** Main's token once it is built; null before, and for a visitor. */
    mainToken: token
      ? derived([token], (s): Token | null => (s.status === "ready" ? s.value.metadata : null))
      : memoryStore<Token | null>(null).readonly,
    /** Null for a visitor. */
    account,
    /** Null for a visitor; built once a route that needs assets sets `assetsWanted`. */
    token,
    teeSigner,
    assetsWanted: core.assetsWanted,
    /** Main's balance: cached until the token is built, then live. */
    get balances() {
      return (balances ??= createBalances(
        core.balanceStore?.view ?? NO_RECORDS,
        {
          network: deps.page.config.network,
          account: accountRecord?.view ?? NOTHING_STORED,
          activeToken,
        },
        milestones.sync,
        deps.page.now,
      ))
    },
    /** Stops the session's tasks, watchers and services; its namespace stops hearing commits. */
    close: () => {
      runtime.stop()
      milestones.stop()
      features.close()
      token?.close()
      account?.close()
      teeSigner.close()
      core.ended.abort()
    },
  }
  // Copied as descriptors, so a part built on its first read is not built here.
  const parts = Object.getOwnPropertyDescriptors(features.parts)
  const opened = Object.defineProperties(session, parts) as typeof session &
    SessionFeatures["parts"]
  features.started(opened)
  return opened
}

export type ChainSession = Pick<Session, "wallet" | "contractService">

/** The page's wallet and contracts, once both are ready. */
export const chainOf = async (session: ChainSession, signal?: AbortSignal) => ({
  wallet: await session.wallet.ready(signal),
  contractService: await session.contractService.ready(signal),
})
export type Chain = Awaited<ReturnType<typeof chainOf>>

/** An account session's wallet, contracts and account, once each is ready. */
export async function signerKitOf(
  session: ChainSession & Pick<Session, "account">,
  signal?: AbortSignal,
) {
  if (!session.account) throw new WalletError("wallet.notReady", "no account session")
  return { ...(await chainOf(session, signal)), account: await session.account.ready(signal) }
}

/** An account session's wallet, contracts, account and token, once each is ready. */
export async function accountKitOf(
  session: ChainSession & Pick<Session, "account" | "token">,
  signal?: AbortSignal,
) {
  if (!session.token) throw new WalletError("wallet.notReady", "no account session")
  return {
    ...(await signerKitOf(session, signal)),
    tokenService: await session.token.ready(signal),
  }
}
export type AccountKit = Awaited<ReturnType<typeof accountKitOf>>
