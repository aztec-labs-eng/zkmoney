/**
 * The records the activity feed reads, as stores over the session's domain stores, the records not
 * yet moved onto persistent stores, and the shared clock.
 */
import type { OldVersionWithdrawal } from "../../core/migration/OldVersionWithdrawalStorage"
import type { UpgradeActivity } from "../../core/migration/upgradeActivity"
import type { SipaProcessingState } from "../../core/services/deposits/sipaProcessing"
import type { Transaction } from "../../types/transactions"
import type { FeedSources } from "./activityFeed"
import type { BackupRotationRecord } from "../backup/backupRotations"
import type { BridgeIns } from "../deposits/bridgeIns"
import { bestEffort } from "../errors"
import { legacyStore, type Sourced } from "../store/legacyStore"
import type { MoveStore } from "../moves/moves"
import type { Operations } from "../operations/operations"
import type { Paylinks } from "../paylinks/paylinks"
import type { RecordSet } from "../store/persistentStore"
import type { Loaded } from "../store/recordSource"
import type { Requests } from "../messaging/requests"
import type { SipaDeposits } from "../deposits/sipaDeposits"
import { derived, type ReadonlyStore } from "../store/store"
import type { Withdrawals } from "../withdrawals/withdrawals"

/** The account's upgrade runs: each session's feed loads its own account's. */
export function upgradesStore(
  upgrades: UpgradeActivity,
): ReadonlyStore<Sourced<FeedSources["upgrades"]>> {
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
    { items: [], recipients: new Set(), loaded: false },
  )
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
  requests: Pick<Requests, "view" | "loaded">,
  withdrawals: Pick<Withdrawals, "list">,
  sipaDeposits: Pick<SipaDeposits, "view">,
  bridgeIns: Pick<BridgeIns, "list">,
  processing: ReadonlyStore<ReadonlyMap<string, SipaProcessingState>>,
  paylinks: Pick<Paylinks, "view">,
  operations: Pick<Operations, "view">,
  moves: Pick<MoveStore, "view">,
  movesReplayed: ReadonlyStore<boolean>,
  rollup: {
    upgrades: ReadonlyStore<Sourced<FeedSources["upgrades"]>>
    oldVersionWithdrawals: ReadonlyStore<Loaded<OldVersionWithdrawal>>
  },
  rotations: ReadonlyStore<RecordSet<BackupRotationRecord>>,
  catchingUp: ReadonlyStore<boolean>,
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
      rollup.upgrades,
      moves.view,
      movesReplayed,
      rollup.oldVersionWithdrawals,
      processing,
      rotations,
      catchingUp,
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

/** A feed listing `rows`. */
export function feedSources(
  base: ReadonlyStore<FeedBase>,
  rows: ReadonlyStore<RecordSet<Transaction>>,
): ReadonlyStore<FeedSources> {
  return derived([base, rows] as const, (base, rows) => ({ ...base, rows }))
}
