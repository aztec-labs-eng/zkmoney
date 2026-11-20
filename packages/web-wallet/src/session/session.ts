/**
 * The account's stores, services and tasks, built once per page and handed down by `useSession`. A
 * page serves one account: another account's sign-in reloads the page (`reloadIfSessionSwitched`),
 * so nothing here follows an account change. A page with no account, such as a link's visitor, runs on
 * the anonymous namespace until its first sign-in replaces it; its views and their watchers start
 * only once something reads them.
 */
import {
  WalletError,
  openAccount,
  type Loaded,
  type OldVersionWithdrawal,
  type UpgradeActivity,
  createAccountRecord,
  createBackupRotations,
  createBalanceStore,
  createContacts,
  createMoveStore,
  savingsHoldingRef,
  createReceiveCodes,
  createXmtpCursors,
  createXmtpInbox,
  createOwedClaims,
  createWithdrawFunnel,
  createBackupFunnel,
  createBurnDurations,
  createIdentity,
  type AccountRecord,
  createTransfers,
  createOperations,
  createPaylinks,
  createBalances,
  createBridgeIns,
  createMilestones,
  createNotifications,
  createNameClaims,
  createUnresolvedSends,
  createZkJwtProofs,
  createRegistrations,
  createSavedPreviousAccount,
  createSipaDeposits,
  createWithdrawals,
  derived,
  memoryStore,
  startRuntime,
  openTeeSigner,
  openToken,
  withdrawalTracker,
  type AccountService,
  type Balances,
  type CatchUp,
  type Database,
  type PendingRegistrationRecord,
  type RegistrationChange,
  type ReadonlyStore,
  type Store,
  type RecordSet,
  type SipaDeposit,
  type Runtime,
  type Service,
  type SavedPreviousAccount,
  type SipaProcessingObserver,
  type Task,
  type TeeSignerSource,
  type UnreadableRotationRow,
  type Withdrawals,
} from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import type {
  AlphaAuthService,
  CommitSecretInput,
  ContractService,
  Network,
  ObsidionAccount,
  ObsidionWallet,
  Token,
  TokenService,
} from "@obsidion/sdk"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { useEffect } from "react"
import type { WebAlphaAuthService } from "../platform/auth/WebAlphaAuthService"
import { recordAddress } from "../platform/auth/WebPasskeyIdentityMap"
import type { DeviceState } from "../platform/storage/deviceKeys"
import type { SessionLock } from "../platform/storage/activeStorage"
import { SIPA_SLOTS_PREFIX, WEB_STORAGE_PREFIX } from "../platform/storage/storageKeys"

/** `id` is null for the namespace a page with no account writes under. */
export type Namespace = { readonly id: string | null; readonly prefix: string }

export const namespaceOf = (id: string | null): Namespace => ({
  id,
  prefix: WEB_STORAGE_PREFIX + (id ? `${id}.` : ""),
})

/** The committed account's namespace, or the anonymous one when there is none. */
export const activeNamespace = (device: ReadonlyStore<DeviceState>): Namespace =>
  namespaceOf(device.get().storageId)

/** The session parts a rotated wallet's previous-account watcher reads and saves. */
export interface PreviousAccountParts {
  /** The session these parts are of: its keys sign and its record names the account. */
  session: Pick<
    Session,
    | "auth"
    | "nameClaims"
    | "identity"
    | "page"
    | "subscriptionChecks"
    | "oweFpcRefuel"
    | "contractService"
  >
  saved: SavedPreviousAccount
  /** The session's SIPA passes over another account of its key; null for a visitor. */
  pipeline: {
    passFor(
      recipient: AztecAddress,
      tokenServiceFor: (l2Token: string) => Promise<Pick<TokenService, "claimSweptDeposit">>,
    ): Promise<{ completed: boolean }>
    historyFor(recipient: AztecAddress): Promise<{ completed: boolean }>
  } | null
  /**
   * What `shares` of the holding whose share token is `token` redeem for, in dollars; undefined
   * where the deployment has no such holding.
   */
  savingsValue(token: string, shares: bigint): Promise<bigint | undefined>
}

/** What an account's session reads beside what every session does. */
export interface SignInDeps {
  storageId: string
  auth(wallet: ObsidionWallet): AlphaAuthService
  createToken(wallet: ObsidionWallet, account: ObsidionAccount): Promise<TokenService>
  /** The account a sign-in just built: the unlock returns it. */
  handoff?: ObsidionAccount
  /** Hears a saved backup rotation that fails its check: telemetry's source. */
  backupRotationUnreadable?(row: UnreadableRotationRow): void
  /** A rotated wallet's previous account, whose history its own scans read. */
  previousAccount?: {
    /** Serves the session whose parts these are; the answer lets go of it. */
    serve(parts: PreviousAccountParts): () => void
    /** Finds the account and saves it for the feed and the bell; undefined while there is none. */
    locate(wallet: ObsidionWallet): Promise<string | undefined>
    /** The account once the PXE can read its events; undefined while there is none. */
    registeredAddress(wallet: ObsidionWallet): Promise<string | undefined>
    /** Records the deposits it was paid, claiming nothing; answers whether the scan read all. */
    readHistory(wallet: ObsidionWallet): Promise<boolean>
  }
}

export interface SessionDeps {
  namespace: Namespace
  database: Database
  /** The page's, as are `database`, `device`, `sessionLock` and `visible`. */
  auth: WebAlphaAuthService
  device: ReadonlyStore<DeviceState>
  sessionLock: SessionLock
  leaving: Store<boolean>
  /** The page's: it outlives every session. */
  wallet: Service<ObsidionWallet>
  /** The page's, over `wallet`. */
  contractService: Service<ContractService>
  visible: ReadonlyStore<boolean>
  catchUp: CatchUp
  teeSignerSource: TeeSignerSource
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
  /** The feature tasks and parts over the session's core (`app/sessionTasks.ts`). */
  features(core: Core): SessionFeatures
  /** What every session of the page shares (`app/sessionDeps.ts`). */
  page: SessionPage
}

/** The deps of this page's session for a namespace: `app/sessionDeps.ts` builds them. */
export type PageSessionDeps = (namespace: Namespace, handoff?: ObsidionAccount) => SessionDeps

/** The page's one way to change sessions; `app/sessionDeps.ts` builds it over the page's deps. */
export interface PageSessions {
  switchTo(namespace: Namespace, handoff?: ObsidionAccount): Session
}

/**
 * What a session holds beside its core: the page it shares (`page`, which `app/sessionDeps.ts`
 * declares), and the views, services and stores its features build. Each domain declares the members
 * it builds, by declaration merging, so `session/` names no feature.
 */
export interface SessionParts {}
type SessionPage = SessionParts extends { page: infer P } ? P : never

/** The session's Tasks a caller wakes by name: each domain declares the ones it builds. */
export interface SessionTasks {
  withdrawalTracker: Task
}

/** What a session's features build over its core: `app/sessionTasks.ts` builds them. */
export interface SessionFeatures {
  tasks: readonly Task[]
  named: Omit<SessionTasks, "withdrawalTracker">
  /** Each part the session holds, or a getter that builds it on its first read. */
  parts: Omit<SessionParts, "page">
  /** Called once the session's runtime runs `tasks`. */
  started(): void
  close(): void
}

const NO_RECORDS: ReadonlyStore<RecordSet<never>> = memoryStore({
  records: [],
  loaded: true,
  failed: false,
}).readonly
const NOTHING_STORED = memoryStore({ value: undefined, loaded: true }).readonly

/**
 * What a session builds before its features: its stores, services and milestones. `detect` wakes
 * registration detection: a record opened, or its address showed its first funds.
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
      db: deps.database.scoped(WEB_STORAGE_PREFIX),
      scope: namespace.id,
      slots: deps.database.scoped(SIPA_SLOTS_PREFIX),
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
    legacy: { db: deps.database.scoped(WEB_STORAGE_PREFIX), scope: namespace.id },
    transfers,
  })
  const zkJwtProofs = createZkJwtProofs({ db, now })
  /** The account's address as this browser's passkey map records it, at the session's open. */
  const opened = () => {
    const { storageId, passkeyMap, credentialId } = deps.device.get()
    if (namespace.id === null || storageId !== namespace.id || !credentialId) return undefined
    return recordAddress(passkeyMap, deps.page.config.rpId, credentialId)
  }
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
  const backupRotations = signIn
    ? createBackupRotations({ db, onUnreadable: signIn.backupRotationUnreadable })
    : null
  const backupFunnel = signIn ? createBackupFunnel({ db }) : null
  const moves = createMoveStore(db, {
    withdrawals: withdrawals.ready,
    sky: async () =>
      savingsHoldingRef(await deps.page.chain.holdings.read(), deps.page.config.holdings),
  })
  const receiveCodes = signIn ? createReceiveCodes({ db, legacy: deps.database }) : null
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
  return {
    deps,
    ended,
    db,
    wallet,
    contractService,
    transfers,
    operations,
    paylinks: createPaylinks({ db, transfers }),
    withdrawals,
    bridgeIns,
    sipaDeposits,
    registrations,
    nameClaims,
    zkJwtProofs,
    identity,
    unresolvedSends,
    /** Why each deposit waits for its sweep; undefined while L1 cannot be read. */
    sipaProcessingObserver: () => (observer ??= deps.sipaProcessingObserver?.(sipaDeposits.view)),
    notifications: createNotifications({ db, now }),
    savedPreviousAccount: createSavedPreviousAccount(db),
    milestones: createMilestones({ catchUp: deps.catchUp, sinceLoad: () => performance.now() }),
    teeSigner,
    assetsWanted,
    accountRecord,
    contacts,
    backupRotations,
    backupFunnel,
    moves,
    receiveCodes,
    xmtpCursors,
    xmtpInbox,
    owedClaims: createOwedClaims({ db }),
    withdrawFunnel: createWithdrawFunnel({ db }),
    burnDurations: createBurnDurations({ db }),
    rollup: deps.rollup,
    balanceStore,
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
    auth: deps.auth,
  }
}

/** What `app/sessionTasks.ts` builds a session's features over. */
type Core = ReturnType<typeof openCore>

/**
 * An open session: its stores, services and tasks, and the parts its features build over them,
 * which each domain declares in `SessionParts`. Deps a task builds take a `Pick` of it, which the
 * core it is built over satisfies.
 */
export interface Session
  extends Omit<Core, "deps" | "ended" | "rollup" | "sipaProcessingObserver">,
    Pick<SessionDeps, "namespace" | "database" | "device" | "sessionLock" | "leaving">,
    SessionParts {
  readonly network: Network
  readonly sipaProcessingObserver: SipaProcessingObserver | undefined
  tasks: SessionTasks
  readonly balances: Balances
  readonly mainToken: ReadonlyStore<Token | null>
  close(): void
}

/** Builds a session from its deps; `switchSession` makes one current. */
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
    pace: deps.page.pace,
    now: deps.page.now,
    sinceLoad: () => performance.now(),
  })
  features.started()
  const session = {
    namespace,
    page: deps.page,
    /** The page's database, every namespace's. */
    database: deps.database,
    auth: deps.auth,
    device: deps.device,
    sessionLock: deps.sessionLock,
    leaving: deps.leaving,
    get network() {
      return deps.page.config.network
    },
    /** The account's database: a scan cursor kept here saves with the rows. */
    db,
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
    /** The account's sealed zkJWT proofs for email-locked links. */
    zkJwtProofs: core.zkJwtProofs,
    /** The account's desktop deposit approved with no known hash, if one is held. */
    unresolvedSends: core.unresolvedSends,
    /** The account this namespace entered; the first render reads it loaded. */
    identity: core.identity,
    /** A rotated wallet's previous account as last found; the watcher saves it. */
    savedPreviousAccount: core.savedPreviousAccount,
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
  return Object.defineProperties(session, parts) as typeof session & SessionFeatures["parts"]
}

// eslint-disable-next-line no-restricted-syntax -- ZKM-1778
const current = memoryStore<Session | null>(null)
/** The first account this page served: no other account's stores open before it reloads. */
// eslint-disable-next-line no-restricted-syntax -- ZKM-1778
let pageAccount: string | undefined

/** The open session: null before boot opens one and once sign-out closes it. */
export const openedSession: ReadonlyStore<Session | null> = current.readonly

/** Whether the committed account is not the one this page served, so the page must reload. */
export function servesAnotherAccount(device: ReadonlyStore<DeviceState>): boolean {
  const id = device.get().storageId
  return id !== null && pageAccount !== undefined && id !== pageAccount
}

/** The session a switch makes current, and the open one it replaces when it opens one. */
type Switch = { next: Session; replaces?: Session | null }

function nextSession(
  namespace: Namespace,
  sessions: PageSessionDeps,
  handoff?: ObsidionAccount,
): Switch {
  const open = current.get()
  if (namespace.id !== null && (pageAccount ??= namespace.id) !== namespace.id) {
    console.error("[session] another account signed in on this page; it serves the first one")
    return open ? { next: open } : nextSession(namespaceOf(null), sessions)
  }
  // A hand-off over a record that failed to open gets a new session, which reads the save.
  const failed =
    handoff && open?.accountRecord?.view.get().failed && open.namespace.id === namespace.id
  if (open && !failed && (open.namespace.id === namespace.id || open.namespace.id !== null)) {
    if (handoff) open.account?.handOff(handoff)
    return { next: open }
  }
  return { next: openSession(sessions(namespace, handoff)), replaces: open }
}

/**
 * Makes the namespace's session current: at boot and from the demo seed. The same namespace keeps
 * the open session, which takes `handoff` as its account, unless its account record failed to
 * open; an open account's session stays until it closes. Another account's never opens on this
 * page: its sign-in reloads first, and reaching here instead is a bug. `sessions` builds the deps
 * of a session this opens.
 */
export function switchSession(
  namespace: Namespace,
  sessions: PageSessionDeps,
  handoff?: ObsidionAccount,
): Session {
  const { next, replaces } = nextSession(namespace, sessions, handoff)
  if (replaces === undefined) return next
  replaces?.close()
  current.set(next)
  return next
}

/**
 * Gives the account a sign-in built to the committed account's session, which it returns: a flow
 * that started in `session` carries on in that one.
 */
export const handOffAccount = (session: Session, account: ObsidionAccount): Session =>
  session.page.switchTo(activeNamespace(session.device), account)

/** Stops the open session's work for a page that is leaving; it stays current for the last render. */
export function stopSession(): void {
  current.get()?.close()
}

export function closeSession(): void {
  current.get()?.close()
  current.set(null)
}

/** Resolves once each store the first render reads has loaded or failed. */
export const sessionLoaded = async (open: Session): Promise<void> =>
  void (await Promise.allSettled([open.registrations.ready, open.identity.ready]))

/**
 * Follows each saved change of the session pointers: a sign-in, or a rejected key's removal. A
 * session it opens becomes current once its registrations and identity have loaded, so no reader
 * sees them unloaded; the replaced session's work stops at once.
 */
export async function followSavedSession(
  device: ReadonlyStore<DeviceState>,
  sessions: PageSessionDeps,
): Promise<void> {
  const namespace = activeNamespace(device)
  const open = current.get()
  const { next, replaces } =
    namespace.id === null && open && open.namespace.id !== null
      ? { next: openSession(sessions(namespace)), replaces: open }
      : nextSession(namespace, sessions)
  replaces?.close()
  await sessionLoaded(next)
  if (replaces === undefined) return
  // A switch that landed while this one loaded stands.
  if (current.get() !== replaces) return next.close()
  current.set(next)
}

/** What a commit takes from the session it starts in: the page's auth, pointers and switch. */
export type CommitScope = Pick<Session, "auth" | "device"> & { page: PageSessions }

/**
 * Commits a sign-in's secret, and hands back the committed namespace's session: the commit waits
 * for the page to follow its pointers, so that is the session it made current.
 */
export async function commitSecret(
  session: CommitScope,
  input: CommitSecretInput,
  stillOwns: () => boolean,
): Promise<{ generation: number; session: Session } | false> {
  const generation = await session.auth.commitSecret(input, stillOwns)
  if (generation === false) return false
  return { generation, session: session.page.switchTo(activeNamespace(session.device)) }
}

/** The open session's account record; none for a visitor or before a session opens. */
export const accountsOfSession = () => current.get()?.accountRecord ?? null

/**
 * The committed account's record. A sign-in commits before the page switches to it, so a commit
 * of another account than `session`'s writes to that account's own namespace.
 */
export function signedInAccount(
  session: Pick<Session, "device" | "namespace" | "accountRecord" | "database" | "page">,
): AccountRecord {
  const committed = activeNamespace(session.device)
  const record =
    session.namespace.prefix === committed.prefix
      ? session.accountRecord
      : committed.id === null
      ? null
      : createAccountRecord({
          db: session.database.scoped(committed.prefix),
          now: session.page.now,
        })
  if (!record) throw new WalletError("wallet.notReady", "no account session")
  return record
}

/** The open session; a view renders only once boot opens one. */
export function useSession(): Session {
  const open = useStore(current.readonly)
  if (!open) throw new WalletError("unknown", "no session is open")
  return open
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
export async function accountKitOf(session: ChainSession & Pick<Session, "account" | "token">) {
  if (!session.token) throw new WalletError("wallet.notReady", "no account session")
  return { ...(await signerKitOf(session)), tokenService: await session.token.ready() }
}
export type AccountKit = Awaited<ReturnType<typeof accountKitOf>>

/** Builds the session's token and TEE signer once `ready`; they stay up for the session. */
export function useStartAssets(ready: boolean): void {
  const { assetsWanted } = useSession()
  // eslint-disable-next-line local/effect-hook -- ZKM-1945
  useEffect(() => {
    if (ready) assetsWanted.set(true)
  }, [ready, assetsWanted])
}
