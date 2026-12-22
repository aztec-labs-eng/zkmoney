import {
  bestEffort,
  derived,
  OPEN,
  PENDING,
  legacyStore,
  mergedRows,
  operationRows,
  type BackupRotationRecord,
  type BridgeIns,
  type Transfers,
  type ContactActivitySources,
  type FeedBase,
  type FeedSources,
  type Loaded,
  type OldVersionWithdrawal,
  type Operations,
  type PaylinkRecord,
  type Paylinks,
  type ReadonlyStore,
  type RecordSet,
  type Session,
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

function upgradesStore(upgrades: UpgradeActivity): ReadonlyStore<Sourced<FeedSources["upgrades"]>> {
  void bestEffort("unknown", upgrades.changed())
  return legacyStore(
    {
      read: () => ({
        items: upgrades.items(),
        recipients: upgrades.recipients(),
        loaded: upgrades.loaded(),
      }),
      // eslint-disable-next-line local/listener-set -- ZKM-1625
      subscribe: (listener) => upgrades.onChanged(listener),
    },
    NO_UPGRADES,
  )
}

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

function transferRows(
  operations: Pick<Operations, "view">,
  keep?: (op: TransferOperation) => boolean,
): ReadonlyStore<RecordSet<Transaction>> {
  return derived([operations.view], (ops) => operationRows(ops, keep))
}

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
  syncing: ReadonlyStore<boolean>,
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
      syncing,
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
      booting,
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
      oldVersionWithdrawalsUnread: oldVersionWithdrawals.failed,
      processing,
      rotations: rotations.loaded && !rotations.failed ? rotations.records : "unread",
      rotationsFailed: rotations.failed,
      syncing: booting,
      now,
    }),
  )
}

export function feedSources(
  base: ReadonlyStore<FeedBase>,
  rows: ReadonlyStore<RecordSet<Transaction>>,
): ReadonlyStore<FeedSources> {
  return derived([base, rows] as const, (base, rows) => ({ ...base, rows }))
}

export function feedRows(
  session: Pick<Session, "feed" | "feedBase" | "homeRows" | "transfers">,
  rows?: ReadonlyStore<RecordSet<Transaction>>,
  txHash?: string,
): ReadonlyStore<FeedSources> {
  if (!txHash) return rows ? feedSources(session.feedBase, rows) : session.feed
  const listed = rows ?? session.homeRows
  const shown = session.transfers.where("hash", txHash.toLowerCase())
  return feedSources(
    session.feedBase,
    derived([mergedRows([listed, shown]), listed], (all, own) => ({
      ...all,
      loaded: own.loaded,
      failed: own.failed,
    })),
  )
}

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

const settled = ({ loaded, failed }: { loaded: boolean; failed: boolean }) => loaded || failed

const RECENT_PEOPLE_ROWS = 100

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
