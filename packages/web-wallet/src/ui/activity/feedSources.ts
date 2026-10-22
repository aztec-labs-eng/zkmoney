/**
 * The records the activity feed reads, as one store over the account's domain stores and the
 * shared clock.
 */
import {
  UpgradeActivity,
  memoryStore,
  derived,
  onRefundInFlightChanged,
  legacyRecords,
  refundsInFlight,
  syncCatchUp,
  type ContactActivitySources,
  type FeedSources,
  type Loaded,
  type ReadonlyStore,
  type Registrations,
  type SipaProcessingState,
  type WithdrawalRecord,
} from "@obsidion/front-core"
import { bridgeActivityFeed, sipaProcessingObserver } from "../../features/deposit/sipaProcessing"
import { getPendingStore, replacedRegistrations } from "../../features/onboarding/webRegistration"
import { getSavingsMoveStore } from "../../features/savings/savingsMoveStore"
import { getWithdrawalStore } from "../../features/withdraw/withdrawGateway"
import { getOldVersionWithdrawalStore } from "../../features/withdraw/oldVersionWithdrawals"
import { wallClock } from "../../lib/clock"
import { activityRows } from "../../platform/storage/activity"
import { depositRecords, requestsView } from "../../platform/storage/requests"
import { webStorage } from "../../platform/storage/WebStorageAdapter"

/** A source that only says "changed": a counter, bumped while something listens. */
function changes(subscribe: (listener: () => void) => () => void): ReadonlyStore<number> {
  const count = memoryStore(0)
  return {
    get: count.get,
    subscribe(listener) {
      const off = count.subscribe(listener)
      const offSource = subscribe(() => count.update((n) => n + 1))
      return () => {
        offSource()
        off()
      }
    },
  }
}

function upgradesStore(): ReadonlyStore<FeedSources["upgrades"]> {
  const upgrades = UpgradeActivity.get(webStorage)
  return derived([changes((listener) => upgrades.onChanged(listener))], () => ({
    items: upgrades.items(),
    recipients: upgrades.recipients(),
    loaded: upgrades.loaded(),
  }))
}

function processingStore(): ReadonlyStore<ReadonlyMap<string, SipaProcessingState>> {
  const observer = sipaProcessingObserver()
  const none = memoryStore(0).readonly
  return derived(
    [depositRecords(), observer ? changes((listener) => observer.subscribe(listener)) : none],
    (deposits) => {
      const states = new Map<string, SipaProcessingState>()
      for (const { sipaAddress } of deposits.records) {
        const state = observer?.stateFor(sipaAddress)
        if (state) states.set(sipaAddress.toLowerCase(), state)
      }
      return states
    },
  )
}

let withdrawals: ReadonlyStore<Loaded<WithdrawalRecord>> | undefined

export const withdrawalRecords = () => (withdrawals ??= legacyRecords(getWithdrawalStore()))

let sources: ReadonlyStore<FeedSources> | undefined

export function feedSources(): ReadonlyStore<FeedSources> {
  if (sources) return sources
  // Attaches the processing observer and loads the upgrade runs, for the bell's feed too.
  bridgeActivityFeed()
  const refunds: ReadonlyStore<ReadonlySet<string>> = {
    get: refundsInFlight,
    subscribe: onRefundInFlightChanged,
  }
  return (sources = derived(
    [
      activityRows,
      requestsView(),
      depositRecords(),
      withdrawalRecords(),
      upgradesStore(),
      legacyRecords(getSavingsMoveStore()),
      legacyRecords(getOldVersionWithdrawalStore()),
      processingStore(),
      refunds,
      syncCatchUp.status,
      wallClock,
    ] as const,
    (
      rows,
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
      rows,
      requests,
      deposits,
      withdrawals,
      upgrades,
      moves,
      oldVersionWithdrawals: oldVersionWithdrawals.records,
      processing,
      refunding,
      catchingUp: catching,
      now,
    }),
  ))
}

let registrations: ReadonlyStore<Registrations["records"]> | undefined

/** This wallet's registrations, live and replaced. */
export function registrationRecords(): ReadonlyStore<Registrations["records"]> {
  return (registrations ??= derived([legacyRecords(getPendingStore())], (pending) => [
    ...pending.records,
    ...replacedRegistrations(),
  ]))
}

let contacts: ReadonlyStore<ContactActivitySources> | undefined

/** What `recentContacts` reads: every interaction with a contact, whatever the feed shows. */
export function contactActivity(): ReadonlyStore<ContactActivitySources> {
  return (contacts ??= derived(
    [activityRows, requestsView(), depositRecords(), withdrawalRecords()] as const,
    (transactions, requests, deposits, burns) => ({
      transactions,
      requests,
      sipaDeposits: deposits.records,
      withdrawals: burns.records,
    }),
  ))
}
