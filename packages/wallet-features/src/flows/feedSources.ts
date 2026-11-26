/**
 * The records the activity feed reads, as stores over the session's domain stores, the records not
 * yet moved onto persistent stores, and the shared clock.
 */
import {
  bestEffort,
  createRequests,
  derived,
  OPEN,
  PENDING,
  legacyStore,
  mergedRows,
  operationRows,
  syncCatchUp,
  type BackupRotationRecord,
  type BridgeIns,
  type Transfers,
  type ContactActivitySources,
  type Database,
  type FeedBase,
  type FeedSources,
  type Loaded,
  type OldVersionWithdrawal,
  type Operations,
  type PaylinkRecord,
  type Paylinks,
  type ReadonlyStore,
  type Reads,
  type RecordSet,
  type Requests,
  type MoveStore,
  type SipaDeposits,
  type SipaProcessingState,
  type Sourced,
  type Transaction,
  type TransferOperation,
  type UpgradeActivity,
  type Withdrawals,
} from "@obsidion/front-core/headless"

// eslint-disable-next-line no-restricted-syntax -- ZKM-1625
const NO_UPGRADES: FeedSources["upgrades"] = { items: [], recipients: new Set(), loaded: false }

/** The account's upgrade runs: each session's feed loads its own account's. */
function upgradesStore(upgrades: UpgradeActivity): ReadonlyStore<Sourced<FeedSources["upgrades"]>> {
  void bestEffort("unknown", upgrades.changed())
  return legacyStore(
    {
      read: () => ({
        items: upgrades.items(),
        recipients: upgrades.recipients(),
        loaded: upgrades.loaded(),
      }),
      subscribe: (listener) => upgrades.onChanged(listener),
    },
    NO_UPGRADES,
  )
}

/**
 * What Home reads beside its window: every pending row, every row that pays a request, the links
 * still in escrow, and this device's transfers, each of which is its operation.
 */
export interface ActivityReads {
  pending: ReadonlyStore<RecordSet<Transaction>>
  open: ReadonlyStore<RecordSet<PaylinkRecord>>
  paying: ReadonlyStore<RecordSet<Transaction>>
  transfers: ReadonlyStore<RecordSet<Transaction>>
}

export function activityReads(
  transfers: Transfers,
  paylinks: Paylinks,
  operations: Pick<Operations, "view">,
): ActivityReads {
  return {
    pending: transfers.where("pending", PENDING),
    open: paylinks.where("open", OPEN),
    paying: transfers.where("request", {}),
    transfers: transferRows(operations),
  }
}

/** The rows of this device's transfers `keep` lists. */
function transferRows(
  operations: Pick<Operations, "view">,
  keep?: (op: TransferOperation) => boolean,
): ReadonlyStore<RecordSet<Transaction>> {
  return derived([operations.view], (ops) => operationRows(ops, keep))
}

/** What every feed reads beside its rows: every link and every operation among the rest. */
export function feedBase(
  requests: Requests,
  withdrawals: Withdrawals,
  sipaDeposits: SipaDeposits,
  bridgeIns: BridgeIns,
  processing: ReadonlyStore<ReadonlyMap<string, SipaProcessingState>>,
  paylinks: Pick<Paylinks, "view">,
  operations: Pick<Operations, "view">,
  moves: Pick<MoveStore, "view">,
  movesReplayed: ReadonlyStore<boolean>,
  rollup: {
    upgrades: UpgradeActivity
    oldVersionWithdrawals: ReadonlyStore<Loaded<OldVersionWithdrawal>>
  },
  rotations: ReadonlyStore<RecordSet<BackupRotationRecord>>,
  wallClock: ReadonlyStore<number>,
): ReadonlyStore<FeedBase> {
  return derived(
    [
      paylinks.view,
      operations.view,
      requests.view,
      requests.loaded,
      sipaDeposits.view,
      withdrawals.list,
      bridgeIns.list,
      upgradesStore(rollup.upgrades),
      moves.view,
      movesReplayed,
      rollup.oldVersionWithdrawals,
      processing,
      rotations,
      syncCatchUp.status,
      wallClock,
    ] as const,
    (
      links,
      ops,
      requests,
      requestsLoaded,
      deposits,
      withdrawals,
      bridgeIns,
      upgrades,
      moves,
      movesReplayed,
      oldVersionWithdrawals,
      processing,
      rotations,
      catching,
      now,
    ) => ({
      links,
      operations: ops,
      requests,
      requestsLoaded,
      deposits,
      withdrawals,
      bridgeIns,
      upgrades: upgrades.value,
      moves,
      movesReplayed,
      oldVersionWithdrawals: oldVersionWithdrawals.records,
      processing,
      // A funding whose attempt is not read reads as pending; the Passkeys sheet says why.
      rotations: rotations.loaded && !rotations.failed ? rotations.records : "unread",
      catchingUp: catching,
      now,
    }),
  )
}

/** What the feed reads beside the Session's own stores. */
export interface ActivityViewsDeps {
  sipaDeposits: SipaDeposits
  processing: ReadonlyStore<ReadonlyMap<string, SipaProcessingState>>
  movesReplayed: ReadonlyStore<boolean>
  rollup: Parameters<typeof feedBase>[9]
  rotations: ReadonlyStore<RecordSet<BackupRotationRecord>>
  wallClock: ReadonlyStore<number>
  /** The page's database, which holds older builds' unlisted Receive codes. */
  legacy?: Pick<Reads, "get">
}

/** The account's requests, and what its feeds and contact lists read. */
export function activityViews(
  session: {
    db: Database
    transfers: Transfers
    paylinks: Paylinks
    operations: Operations
    withdrawals: Withdrawals
    bridgeIns: BridgeIns
    moves: Pick<MoveStore, "view">
  },
  deps: ActivityViewsDeps,
) {
  const { db, transfers, paylinks, operations, withdrawals } = session
  const reads = activityReads(transfers, paylinks, operations)
  const requests = createRequests({
    db,
    // A request this device paid is paid by its send's operation.
    payments: derived(
      [mergedRows([reads.paying, reads.transfers]), deps.sipaDeposits.view] as const,
      (rows, sipa) => ({
        rows: rows.records,
        deposits: sipa.records,
        loaded: rows.loaded && sipa.loaded,
        failed: rows.failed || sipa.failed,
      }),
    ),
    ...(deps.legacy && { legacy: deps.legacy }),
  })
  const base = feedBase(
    requests,
    withdrawals,
    deps.sipaDeposits,
    session.bridgeIns,
    deps.processing,
    paylinks,
    operations,
    session.moves,
    deps.movesReplayed,
    deps.rollup,
    deps.rotations,
    deps.wallClock,
  )
  // Home: the window, with every pending row and request payment.
  const homeRows = mergedRows([transfers.view, reads.pending, reads.paying, reads.transfers])
  return {
    requests,
    reads,
    feedBase: base,
    homeRows,
    feed: feedSources(base, homeRows),
    contactActivity: contactActivity(transfers, reads, requests, withdrawals, deps.sipaDeposits),
  }
}

/** A feed listing `rows`. */
export function feedSources(
  base: ReadonlyStore<FeedBase>,
  rows: ReadonlyStore<RecordSet<Transaction>>,
): ReadonlyStore<FeedSources> {
  return derived([base, rows] as const, (base, rows) => ({ ...base, rows }))
}

/** The rows exchanged with these L2 addresses, this device's sends to them among them. */
export function peerRows(
  transfers: Pick<Transfers, "where">,
  operations: Pick<Operations, "view">,
  addresses: readonly string[],
): ReadonlyStore<RecordSet<Transaction>> {
  const peers = new Set(addresses.map((address) => address.toLowerCase()))
  return mergedRows([
    ...[...peers].map((address) => transfers.where("peer", address)),
    transferRows(operations, (op) => op.kind === "send" && peers.has(op.payload.to.toLowerCase())),
  ])
}

/** A failed read counts as read: a list shows what it has. */
const settled = ({ loaded, failed }: { loaded: boolean; failed: boolean }) => loaded || failed

/** The newest rows the recent people are read from. */
const RECENT_PEOPLE_ROWS = 100

/** What `recentContacts` reads: the newest interactions with contacts, whatever the feed shows. */
export function contactActivity(
  transfers: Transfers,
  reads: Pick<ActivityReads, "transfers">,
  requests: Requests,
  withdrawals: Withdrawals,
  sipaDeposits: SipaDeposits,
): ReadonlyStore<ContactActivitySources> {
  const recent = transfers.where("time", { reverse: true, limit: RECENT_PEOPLE_ROWS })
  return derived(
    [
      mergedRows([recent, reads.transfers]),
      recent,
      reads.transfers,
      requests.view,
      requests.settled,
      sipaDeposits.view,
      withdrawals.list,
      withdrawals.settled,
    ] as const,
    (transactions, newest, own, requests, requestsSettled, deposits, burns, burnsSettled) => ({
      // Each read on its own: `mergedRows` reports a failure while another read is still loading.
      hydrated:
        settled(newest) && settled(own) && settled(deposits) && requestsSettled && burnsSettled,
      transactions: transactions.records,
      requests,
      sipaDeposits: deposits.records,
      withdrawals: burns.records,
    }),
  )
}

declare module "@obsidion/front-core/headless" {
  interface SessionParts {
    reads: ActivityReads
    feedBase: ReturnType<typeof feedBase>
    homeRows: ReadonlyStore<RecordSet<Transaction>>
    feed: ReadonlyStore<FeedSources>
    contactActivity: ReadonlyStore<ContactActivitySources>
  }
}
