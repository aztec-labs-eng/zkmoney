/**
 * The records the activity feed reads, as stores over the session's domain stores, the records not
 * yet moved onto persistent stores, and the shared clock.
 */
import {
  UpgradeActivity,
  derived,
  mergeRecords,
  onRefundInFlightChanged,
  PENDING,
  processingStates,
  legacyRecords,
  refundsInFlight,
  legacyStore,
  syncCatchUp,
  type Activity,
  type ContactActivitySources,
  type FeedSources,
  type Loaded,
  type OldVersionWithdrawal,
  type PendingRegistrationRecord,
  type ReadonlyStore,
  type RecordSet,
  type Registrations,
  type Requests,
  type SipaProcessingObserver,
  type Sourced,
  type Transaction,
  type WithdrawalRecord,
} from "@obsidion/front-core"
import { bridgeActivityFeed } from "../../features/deposit/sipaProcessing"
import {
  getPendingStore,
  replacedRegistrationRecords,
} from "../../features/onboarding/webRegistration"
import { getSavingsMoveStore } from "../../features/savings/savingsMoveStore"
import { getWithdrawalStore } from "../../features/withdraw/withdrawGateway"
import { getOldVersionWithdrawalStore } from "../../features/withdraw/oldVersionWithdrawals"
import { wallClock } from "../../lib/clock"
import { depositRecords } from "../../platform/storage/requests"
import { webStorage } from "../../platform/storage/WebStorageAdapter"

const NO_UPGRADES: FeedSources["upgrades"] = { items: [], recipients: new Set(), loaded: false }

function upgradesStore(): ReadonlyStore<Sourced<FeedSources["upgrades"]>> {
  const upgrades = UpgradeActivity.get(webStorage)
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

// A record source mirrors its list for the page's life, so each is built once per page.
let withdrawals: ReadonlyStore<Loaded<WithdrawalRecord>> | undefined
let moves: ReadonlyStore<FeedSources["moves"]> | undefined
let pending: ReadonlyStore<Loaded<PendingRegistrationRecord>> | undefined
let oldVersionWithdrawals: ReadonlyStore<Loaded<OldVersionWithdrawal>> | undefined

export const withdrawalRecords = () => (withdrawals ??= legacyRecords(getWithdrawalStore()))
const savingsMoves = () => (moves ??= legacyRecords(getSavingsMoveStore()))
export const pendingRegistrations = () => (pending ??= legacyRecords(getPendingStore()))
export const oldVersionWithdrawalRecords = () =>
  (oldVersionWithdrawals ??= legacyRecords(getOldVersionWithdrawalStore()))

/** The activity reads every feed shares: pending rows, paylink rows and request payments. */
export interface ActivityReads {
  pending: ReadonlyStore<RecordSet<Transaction>>
  links: ReadonlyStore<RecordSet<Transaction>>
  paying: ReadonlyStore<RecordSet<Transaction>>
}

export function activityReads(activity: Activity): ActivityReads {
  return {
    pending: activity.query("pending", PENDING),
    links: activity.query("link", {}),
    paying: activity.query("request", {}),
  }
}

export type FeedBase = Omit<FeedSources, "rows"> & { related: RecordSet<Transaction> }

/** What every feed reads beside the rows it lists. */
export function feedBase(
  reads: ActivityReads,
  requests: Requests,
  observer: SipaProcessingObserver | undefined,
): ReadonlyStore<FeedBase> {
  // Attaches the processing observer and loads the upgrade runs, for the bell's feed too.
  bridgeActivityFeed(observer)
  const refunds: ReadonlyStore<ReadonlySet<string>> = {
    get: refundsInFlight,
    subscribe: onRefundInFlightChanged,
  }
  return derived(
    [
      reads.pending,
      reads.links,
      reads.paying,
      requests.view,
      depositRecords(),
      withdrawalRecords(),
      upgradesStore(),
      savingsMoves(),
      oldVersionWithdrawalRecords(),
      processingStates(depositRecords(), observer),
      refunds,
      syncCatchUp.status,
      wallClock,
    ] as const,
    (
      pending,
      links,
      paying,
      requests,
      deposits,
      withdrawals,
      upgrades,
      moves,
      oldVersionWithdrawals,
      processing,
      refunding,
      catching,
      now,
    ) => ({
      related: mergeRecords([pending, links, paying], rowId),
      requests,
      deposits,
      withdrawals,
      upgrades: upgrades.value,
      moves,
      oldVersionWithdrawals: oldVersionWithdrawals.records,
      processing,
      refunding,
      catchingUp: catching,
      now,
    }),
  )
}

const rowId = (row: Transaction) => row.id

/** A feed listing `rows`, with the rows every feed looks up. */
export function feedSources(
  base: ReadonlyStore<FeedBase>,
  rows: ReadonlyStore<RecordSet<Transaction>>,
): ReadonlyStore<FeedSources> {
  return derived([base, rows] as const, ({ related, ...base }, rows) => ({
    ...base,
    rows: mergeRecords([rows, related], rowId),
  }))
}

/** The rows exchanged with these L2 addresses. */
export function peerRows(
  activity: Pick<Activity, "query">,
  addresses: readonly string[],
): ReadonlyStore<RecordSet<Transaction>> {
  const queries = addresses.map((address) => activity.query("peer", address.toLowerCase()))
  return derived(queries, (...sets) => mergeRecords(sets, rowId))
}

/** This wallet's registrations, live and replaced. */
export function registrationRecords(): ReadonlyStore<Registrations["records"]> {
  return derived(
    [pendingRegistrations(), replacedRegistrationRecords()] as const,
    (pending, replaced) => [...pending.records, ...replaced.value],
  )
}

/** The newest rows the recent people are read from. */
const RECENT_PEOPLE_ROWS = 100

/** What `recentContacts` reads: the newest interactions with contacts, whatever the feed shows. */
export function contactActivity(
  activity: Activity,
  requests: Requests,
): ReadonlyStore<ContactActivitySources> {
  const recent = activity.query("time", { reverse: true, limit: RECENT_PEOPLE_ROWS })
  return derived(
    [recent, requests.view, depositRecords(), withdrawalRecords()] as const,
    (transactions, requests, deposits, burns) => ({
      transactions: transactions.records,
      requests,
      sipaDeposits: deposits.records,
      withdrawals: burns.records,
    }),
  )
}
