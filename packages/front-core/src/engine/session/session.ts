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
import { savingsHoldingRef } from "../balances/holdings"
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

export type Namespace = { readonly id: string | null; readonly prefix: string }

export interface SignInDeps {
  storageId: string
  auth(wallet: ObsidionWallet): AlphaAuthService
  createToken(wallet: ObsidionWallet, account: ObsidionAccount): Promise<TokenService>
  handoff?: ObsidionAccount
  backupRotationUnreadable?(row: UnreadableRotationRow): void
}

export interface CorePage extends Pick<Page, "now" | "pace"> {
  config: {
    network: Network
    holdings: readonly string[] | undefined
    invest: readonly string[] | undefined
  }
  savingsMoveTiming: SavingsMoveTimings
  savingsEstimateClock: ReadonlyStore<number>
  chain: Pick<ChainReads, "holdings" | "savingsPrices" | "spotHoldings" | "spotAssets"> & {
    withdrawalRails(): Service<TrackerRails | null>
  }
}

export interface SessionDeps {
  namespace: Namespace
  database: Database
  leaving: Store<Leaving>
  wallet: Service<ObsidionWallet>
  contractService: Service<ContractService>
  visible: ReadonlyStore<boolean>
  catchUp: CatchUp
  teeSignerSource: TeeSignerSource
  sinceLoad(): number
  storagePrefixes: { root: string; sipaSlots: string }
  openedAddress(): string | undefined
  sipaProcessingObserver?(
    deposits: ReadonlyStore<RecordSet<SipaDeposit>>,
  ): SipaProcessingObserver | undefined
  custody(
    registrations: ReadonlyStore<RecordSet<PendingRegistrationRecord>>,
    deposits: ReadonlyStore<RecordSet<SipaDeposit>>,
    withdrawals: Withdrawals["list"],
  ): ReadonlyStore<boolean>
  registrationCommitted?(changes: readonly RegistrationChange[]): void
  signIn?: SignInDeps
  rollup: {
    upgrades: UpgradeActivity
    oldVersionWithdrawals(): ReadonlyStore<Loaded<OldVersionWithdrawal>>
  }
  features(core: SessionCore): SessionFeatures
  page: SessionPage
}

export interface SessionParts {}
type SessionPage = SessionParts extends { page: infer P extends CorePage } ? P : CorePage

export interface SessionTasks {
  withdrawalTracker: Task
  registrationDetection: Task
}

export interface SessionFeatures {
  tasks: readonly Task[]
  named: Omit<SessionTasks, "withdrawalTracker">
  parts: Omit<SessionParts, "page">
  started(session: Session): void
  close(): void
}

const NO_RECORDS: ReadonlyStore<RecordSet<never>> = memoryStore({
  records: [],
  loaded: true,
  failed: false,
}).readonly
const NOTHING_STORED = memoryStore({ value: undefined, loaded: true }).readonly

function openCore(deps: SessionDeps, wake: Runtime["wake"], detect: () => void) {
  const { namespace, wallet, contractService, signIn } = deps
  const { now } = deps.page
  const ended = new AbortController()
  const db = deps.database.scoped(namespace.prefix, ended.signal)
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
    legacyKey: () => {
      const address = opened()?.toLowerCase()
      return address && `webwallet.deposit.unresolved-send.${deps.page.config.network}.${address}`
    },
  })
  let observer: SipaProcessingObserver | undefined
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
    sky: async () =>
      savingsHoldingRef(await deps.page.chain.holdings.read(), deps.page.config.holdings),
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

export type SessionCore = ReturnType<typeof openCore>

export type SessionStores = SessionCore["stores"]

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
    sinceLoad: deps.sinceLoad,
  })
  const session = {
    namespace,
    page: deps.page,
    database: deps.database,
    leaving: deps.leaving,
    get network() {
      return deps.page.config.network
    },
    db,
    stores: core.stores,
    transfers,
    operations: core.operations,
    paylinks,
    withdrawals,
    bridgeIns: core.bridgeIns,
    sipaDeposits,
    registrations: core.registrations,
    nameClaims: core.nameClaims,
    unresolvedSends: core.unresolvedSends,
    identity: core.identity,
    savedPreviousAccount: core.savedPreviousAccount,
    rotationMarks: core.rotationMarks,
    bugReports: core.bugReports,
    get sipaProcessingObserver() {
      return core.sipaProcessingObserver()
    },
    notifications,
    milestones,
    wallet,
    contractService,
    tasks: tasks satisfies SessionTasks,
    withdrawalTracker: tracker,
    wake: (task: Task) => runtime.wake(task),
    accountRecord,
    contacts: core.contacts,
    backupRotations: core.backupRotations,
    backupFunnel: core.backupFunnel,
    moves: core.moves,
    receiveCodes: core.receiveCodes,
    receiveVisits: core.receiveVisits,
    payDetails: core.payDetails,
    splits: core.splits,
    xmtpCursors: core.xmtpCursors,
    xmtpInbox: core.xmtpInbox,
    owedClaims: core.owedClaims,
    withdrawFunnel: core.withdrawFunnel,
    burnDurations: core.burnDurations,
    termsAcceptances: core.termsAcceptances,
    balanceStore: core.balanceStore,
    mainToken: token
      ? derived([token], (s): Token | null => (s.status === "ready" ? s.value.metadata : null))
      : memoryStore<Token | null>(null).readonly,
    account,
    token,
    teeSigner,
    assetsWanted: core.assetsWanted,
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
  const parts = Object.getOwnPropertyDescriptors(features.parts)
  const opened = Object.defineProperties(session, parts) as typeof session &
    SessionFeatures["parts"]
  features.started(opened)
  return opened
}

export type ChainSession = Pick<Session, "wallet" | "contractService">

export const chainOf = async (session: ChainSession, signal?: AbortSignal) => ({
  wallet: await session.wallet.ready(signal),
  contractService: await session.contractService.ready(signal),
})
export type Chain = Awaited<ReturnType<typeof chainOf>>

export async function signerKitOf(
  session: ChainSession & Pick<Session, "account">,
  signal?: AbortSignal,
) {
  if (!session.account) throw new WalletError("wallet.notReady", "no account session")
  return { ...(await chainOf(session, signal)), account: await session.account.ready(signal) }
}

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
