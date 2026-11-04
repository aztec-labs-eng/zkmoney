/**
 * The records the activity feed reads, as stores over the session's domain stores, the records not
 * yet moved onto persistent stores, and the shared clock.
 */
import {
  UpgradeActivity,
  bestEffort,
  derived,
  OPEN,
  PENDING,
  legacyRecords,
  legacyStore,
  operationRows,
  syncCatchUp,
  type BackupRotationRecord,
  type Transfers,
  type ContactActivitySources,
  type FeedSources,
  type Loaded,
  type OldVersionWithdrawal,
  type Operations,
  type PaylinkRecord,
  type Paylinks,
  type ReadonlyStore,
  type RecordSet,
  type Requests,
  type SipaDeposits,
  type SipaProcessingState,
  type Sourced,
  type Transaction,
  type TransferOperation,
  type Withdrawals,
} from "@obsidion/front-core"
import { getBackupRotationStore } from "../../features/backupPasskey/backupRotationStore"
import { getSavingsMoveStore } from "../../features/savings/savingsMoveStore"
import { getOldVersionWithdrawalStore } from "../../features/withdraw/oldVersionWithdrawals"
import { wallClock } from "../../lib/clock"
import { webStorage } from "../../platform/storage/WebStorageAdapter"

const NO_UPGRADES: FeedSources["upgrades"] = { items: [], recipients: new Set(), loaded: false }

/** The account's upgrade runs: each session's feed loads its own account's. */
function upgradesStore(): ReadonlyStore<Sourced<FeedSources["upgrades"]>> {
  const upgrades = UpgradeActivity.get(webStorage)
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

/** This device's backup passkey attempts. A failed read leaves them unloaded, never empty. */
function rotationsStore(): ReadonlyStore<Sourced<readonly BackupRotationRecord[]>> {
  const rotations = getBackupRotationStore()
  return legacyStore(
    { read: () => rotations.list(), subscribe: (listener) => rotations.onChanged(listener) },
    [],
  )
}

// A record source mirrors its list for the page's life, so each is built once per page.
let moves: ReadonlyStore<FeedSources["moves"]> | undefined
let oldVersionWithdrawals: ReadonlyStore<Loaded<OldVersionWithdrawal>> | undefined

const savingsMoves = () => (moves ??= legacyRecords(getSavingsMoveStore()))
export const oldVersionWithdrawalRecords = () =>
  (oldVersionWithdrawals ??= legacyRecords(getOldVersionWithdrawalStore()))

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
    pending: transfers.query("pending", PENDING),
    open: paylinks.query("open", OPEN),
    paying: transfers.query("request", {}),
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

/** Several reads as one, each record once: loaded once all are, failed if any is. */
export function mergedRows<R extends { id: string } = Transaction>(
  sets: readonly ReadonlyStore<RecordSet<R>>[],
): ReadonlyStore<RecordSet<R>> {
  return derived(sets, (...read) => ({
    records: [...new Map(read.flatMap((set) => set.records.map((row) => [row.id, row]))).values()],
    loaded: read.every((set) => set.loaded),
    failed: read.some((set) => set.failed),
  }))
}

export type FeedBase = Omit<FeedSources, "rows">

/** What every feed reads beside its rows: every link and every operation among the rest. */
export function feedBase(
  requests: Requests,
  withdrawals: Withdrawals,
  sipaDeposits: SipaDeposits,
  processing: ReadonlyStore<ReadonlyMap<string, SipaProcessingState>>,
  paylinks: Pick<Paylinks, "view">,
  operations: Pick<Operations, "view">,
): ReadonlyStore<FeedBase> {
  return derived(
    [
      paylinks.view,
      operations.view,
      requests.view,
      requests.loaded,
      sipaDeposits.view,
      withdrawals.list,
      upgradesStore(),
      savingsMoves(),
      oldVersionWithdrawalRecords(),
      processing,
      rotationsStore(),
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
      upgrades,
      moves,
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
      upgrades: upgrades.value,
      moves,
      oldVersionWithdrawals: oldVersionWithdrawals.records,
      processing,
      // A funding whose attempt is unread reads as pending; the Passkeys sheet shows the retry.
      rotations: rotations.loaded ? rotations.value : "unread",
      catchingUp: catching,
      now,
    }),
  )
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
  transfers: Pick<Transfers, "query">,
  operations: Pick<Operations, "view">,
  addresses: readonly string[],
): ReadonlyStore<RecordSet<Transaction>> {
  const peers = new Set(addresses.map((address) => address.toLowerCase()))
  return mergedRows([
    ...[...peers].map((address) => transfers.query("peer", address)),
    transferRows(operations, (op) => op.kind === "send" && peers.has(op.payload.to.toLowerCase())),
  ])
}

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
  const recent = transfers.query("time", { reverse: true, limit: RECENT_PEOPLE_ROWS })
  return derived(
    [
      mergedRows([recent, reads.transfers]),
      requests.view,
      sipaDeposits.view,
      withdrawals.list,
    ] as const,
    (transactions, requests, deposits, burns) => ({
      transactions: transactions.records,
      requests,
      sipaDeposits: deposits.records,
      withdrawals: burns.records,
    }),
  )
}
