/** What Home, a contact's page and the recent people read beside the feed's sources. */
import {
  derived,
  mergedRows,
  OPEN,
  PENDING,
  operationRows,
  type Transfers,
  type ContactActivitySources,
  type Operations,
  type PaylinkRecord,
  type Paylinks,
  type ReadonlyStore,
  type RecordSet,
  type Requests,
  type SipaDeposits,
  type Transaction,
  type TransferOperation,
  type Withdrawals,
} from "@obsidion/front-core"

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
