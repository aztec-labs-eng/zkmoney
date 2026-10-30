/**
 * The account's stores, resources and tasks, built once per page and handed down by `useSession`. A
 * page serves one account: another account's sign-in reloads the page (`reloadIfSessionSwitched`),
 * so nothing here follows an account change. A page with no account, such as a link's visitor, runs on
 * the anonymous namespace until its first sign-in replaces it; its views and their watchers start
 * only once something reads them.
 */
import {
  WalletError,
  accountResource,
  createActivity,
  createBalances,
  createMilestones,
  createNotifications,
  createSipaDeposits,
  createWithdrawals,
  derived,
  memoryStore,
  startRuntime,
  teeSignerResource,
  tokenResource,
  useStore,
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
  type Runtime,
  type SipaDeposits,
  type SipaBroadcastsDeps,
  type SipaProcessingObserver,
  type Task,
  type TeeSignerSource,
  type TokenStorage,
  type TrackerRails,
  type Withdrawals,
} from "@obsidion/front-core"
import type { Fr } from "@aztec-labs/aztec.js/fields"
import type {
  AlphaAuthService,
  ContractService,
  Network,
  ObsidionAccount,
  ObsidionWallet,
  TokenService,
} from "@obsidion/sdk"
import { useEffect } from "react"
import { pageSessionDeps } from "../app/sessionDeps"
import type { SessionFeatures } from "../app/sessionTasks"
import { getActiveStorageId } from "../platform/storage/activeStorage"
import { SIPA_SLOTS_PREFIX, WEB_STORAGE_PREFIX } from "../platform/storage/storageKeys"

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
  /** The feature tasks, services and views over the session's core (`app/sessionTasks.ts`). */
  features(core: SessionCore): SessionFeatures
}

/** What a session builds before its features, and hands them. */
export interface SessionCore {
  deps: SessionDeps
  db: Database
  activity: Activity
  withdrawals: Withdrawals
  sipaDeposits: SipaDeposits
  notifications: Notifications
  milestones: Milestones
  account: AccountResource | null
  token: Resource<TokenService> | null
  /** Why each deposit waits for its sweep; undefined while L1 cannot be read. */
  sipaProcessingObserver(): SipaProcessingObserver | undefined
  withdrawalTracker: Task
  wake: Runtime["wake"]
}

/** The page's side of the broadcasts task: who sends each kind, and the one-proof gate. */
export type BroadcastDeps = Pick<
  SipaBroadcastsDeps<ObsidionWallet>,
  "executors" | "runExclusive" | "busy" | "describe"
> & {
  /** Fires when a proof the task waited on ends. */
  onIdle(listener: () => void): () => void
}

const NO_BALANCES: BalanceSource = {
  load: async () => {},
  list: () => [],
  onListChanged: () => () => {},
}
const NOTHING_STORED = memoryStore({ value: undefined, loaded: true }).readonly
const NO_ROWS = memoryStore({ value: [], loaded: true }).readonly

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
  const tracker = withdrawalTracker({
    wallet,
    store: withdrawals,
    rails: deps.withdrawalRails,
  })
  const features = deps.features({
    deps,
    db,
    activity,
    withdrawals,
    sipaDeposits,
    notifications,
    milestones,
    account,
    token,
    sipaProcessingObserver,
    withdrawalTracker: tracker,
    wake: (task) => runtime.wake(task),
  })
  const tasks = { withdrawalTracker: tracker, ...features.named }
  const runtime = startRuntime([tracker, ...features.tasks], {
    db,
    milestones,
    visible: deps.visible,
  })
  features.started()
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
    /** This page sends the address's broadcast itself: the task leaves it until released. */
    holdBroadcast: features.holdBroadcast,
    /** Owes a registration's broadcast, or keeps its payload for the ticket claim that publishes it. */
    oweRegistrationBroadcast: features.oweRegistrationBroadcast,
    /** The account's SIPA keys; null for a visitor. */
    sipaKeys: features.sipaKeys,
    /** The PXE's SIPA discovery setup, built on first demand. */
    sipaDiscovery: features.sipaDiscovery,
    /** The account's own deposit addresses; null for a visitor. */
    sipaAddresses: features.sipaAddresses,
    /** The SIPA pipeline's watch and last read, and its passes over a previous account. */
    sipaPipeline: features.sipaPipeline,
    /** Sends `params` from the connected L1 wallet and stamps the transfer on its deposit. */
    fundDeposit: features.fundDeposit,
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
    savings: features.savings,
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
      return features.views().requests
    },
    get identity() {
      return features.views().identity
    },
    /** What every activity feed reads beside its rows. */
    get feedBase() {
      return features.views().base
    },
    /** Home's reads beside its window. */
    get reads() {
      return features.views().reads
    },
    /** Home's rows. */
    get homeRows() {
      return features.views().homeRows
    },
    /** Home's feed: the newest rows. */
    get feed() {
      return features.views().feed
    },
    get contactActivity() {
      return features.views().contactActivity
    },
    /** This wallet's registrations, live and replaced. */
    get registrations() {
      return features.views().registrations
    },
    get bell() {
      return features.views().bell
    },
    /** Stops the session's tasks, watchers and resources; its namespace stops hearing commits. */
    close: () => {
      runtime.stop()
      milestones.stop()
      features.close()
      token?.close()
      account?.close()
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
