/**
 * The USD value the account holds on retired versions, kept in `BalanceStorage` beside the live balance
 * and never in its scope. Home counts it until an upgrade starts; what is left once the account is
 * upgraded is abandoned, unless a later check offers to move it. Everything is keyed by the deployment
 * the profile pins, so a repoint never mixes another deployment's old versions in.
 */
import { useMemo, useSyncExternalStore } from "react"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  balanceScope,
  BalanceStorage,
  selectOldVersionTotals,
  useCachedRecords,
  useStore,
  type BalanceRecord,
  type OldVersionDestination,
  type OldVersionKind,
} from "@obsidion/front-core"
import type { Address } from "viem"
import { getConfig } from "../../config/env"
import { isDemoMode } from "../../dev/demoFlag"
import { createExternalState } from "../../lib/externalState"
import { walletStorage } from "../../platform/storage/walletStorage"
import { webStorage } from "../../platform/storage/WebStorageAdapter"
import { useSession } from "../../session/session"
import { useUpgradeLock } from "./upgradeLock"

const pinned = () => getConfig().oxideProfile.portal.toLowerCase()
const prefix = () => `${pinned()}/old/`

/** Where the retired deployment `source` keeps what it holds for `account`. */
export const oldVersionScope = (source: string, account: string) =>
  balanceScope(`${prefix()}${source.toLowerCase()}`, account.toLowerCase())

/** What `records` hold on old versions for `account`. */
export function oldVersionRecords(
  records: readonly BalanceRecord[],
  account: string,
): BalanceRecord[] {
  return records.filter(
    (r) => r.scope.startsWith(prefix()) && r.scope.endsWith(`:${account.toLowerCase()}`),
  )
}

const readKey = (account: string) =>
  `webwallet.oldHoldingsRead/${pinned()}/${account.toLowerCase()}`
const changes = createExternalState(0)
const released = createExternalState(false)
const destinationKinds = createExternalState<ReadonlyMap<string, OldVersionKind> | undefined>(
  undefined,
)
const destinationKindsKey = () => `webwallet.oldSavingsSources/${pinned()}`

/** Where the upgrade lands what the retired deployment holds on `tuple`'s portal. */
export function oldVersionDestinationOf(
  tuple: Pick<OxideEnvTuple, "portal" | "underlying">,
): OldVersionDestination {
  if (tuple.portal.toLowerCase() === pinned()) return { kind: "main" }
  const listing = getConfig().holdings.find(
    (h) => h.portal.toLowerCase() === tuple.portal.toLowerCase(),
  )
  if (listing?.kind !== "spot") return { kind: "yield", portal: tuple.portal as Address }
  return {
    kind: "spot",
    token: tuple.underlying as Address,
    ...(listing.price ? { price: listing.price } : {}),
  }
}

/** A saved list of sources, from a build that kept only Savings's, reads as Savings sources. */
function savedKinds(saved: string): ReadonlyMap<string, OldVersionKind> {
  const parsed = JSON.parse(saved) as string[] | Record<string, OldVersionKind>
  return new Map(
    Array.isArray(parsed) ? parsed.map((source) => [source, "yield"]) : Object.entries(parsed),
  )
}

/** The scan names where each old portal lands. */
export function setOldVersionDestinations(
  current: string,
  destinations: ReadonlyMap<string, { tuple: Pick<OxideEnvTuple, "portal" | "underlying"> }>,
): void {
  const kinds = new Map<string, OldVersionKind>()
  for (const [source, { tuple }] of destinations) {
    if (tuple.portal.toLowerCase() === current.toLowerCase()) continue
    kinds.set(source.toLowerCase(), oldVersionDestinationOf(tuple).kind)
  }
  walletStorage.setItem(destinationKindsKey(), JSON.stringify(Object.fromEntries(kinds)))
  destinationKinds.set(kinds)
}

/** Whether a check has read every old version once for `account`. */
export function oldHoldingsRead(account: string): boolean {
  return walletStorage.getItem(readKey(account)) === "1"
}

/** A check read every old version for `account`: from now on Home shows what is recorded. */
export function markOldHoldingsRead(account: string): void {
  if (oldHoldingsRead(account)) return
  walletStorage.setItem(readKey(account), "1")
  changes.set(changes.get() + 1)
}

const fundsKey = (account: string) =>
  `webwallet.upgradeMovesFunds/${pinned()}/${account.toLowerCase()}`

/**
 * Whether the last check that answered for `account` in this browser offered an upgrade that moves
 * funds; undefined when none answered.
 */
export function upgradeMovedFunds(account: string): boolean | undefined {
  const mark = walletStorage.getItem(fundsKey(account))
  return mark === null ? undefined : mark === "1"
}

export function markUpgradeMovesFunds(account: string, moves: boolean): void {
  if (upgradeMovedFunds(account) === moves) return
  walletStorage.setItem(fundsKey(account), moves ? "1" : "0")
  // Home counts an upgraded account's old versions again while a check offers to move their funds.
  changes.set(changes.get() + 1)
}

/** Nothing can be read in this page, such as with the wallet locked: Home shows what it has. */
export function releaseOldHoldingsWait(release: boolean): void {
  released.set(release)
}

/**
 * What the signed-in account holds on old versions, and whether Home waits for it: no check has
 * read every old version yet. Home hides the total once the upgrade lock is taken, and shows it again
 * after the upgrade only while the last check offers to move funds: an upgrade that did not see them,
 * or funds that reached an old version since. Recorded amounts keep each account's holdings
 * available for the upgrade snapshot.
 */
export function useOldVersionHoldings(): {
  total: bigint
  main: bigint
  savings: bigint
  invest: bigint
  recordedMain: bigint
  recordedSavings: bigint
  recordedInvest: bigint
  pending: boolean
} {
  const { records } = useCachedRecords(useMemo(() => BalanceStorage.get(webStorage), []))
  const changed = useSyncExternalStore(changes.subscribe, changes.get)
  const free = useSyncExternalStore(released.subscribe, released.get)
  const scanned = useSyncExternalStore(destinationKinds.subscribe, destinationKinds.get)
  const saved = walletStorage.getItem(destinationKindsKey())
  const kinds = useMemo(
    () => scanned ?? (saved === null ? undefined : savedKinds(saved)),
    [scanned, saved],
  )
  const account = useStore(useSession().identity, (s) => s.value?.address)
  const lock = useUpgradeLock(account).state
  return useMemo(() => {
    const held = (account ? oldVersionRecords(records, account) : []).map((r) => ({
      source: r.scope.slice(prefix().length, r.scope.lastIndexOf(":")),
      value: BigInt(r.balance),
    }))
    const recorded = selectOldVersionTotals(held, kinds ?? new Map())
    // A held lock's figure already counts them.
    const counted =
      lock === "pending" ||
      (lock === "released" && !!account && upgradeMovedFunds(account) === true)
    const shown = (value: bigint) => (counted ? value : 0n)
    return {
      total: shown(recorded.main + recorded.savings + recorded.invest),
      main: shown(recorded.main),
      savings: shown(recorded.savings),
      invest: shown(recorded.invest),
      recordedMain: recorded.main,
      recordedSavings: recorded.savings,
      recordedInvest: recorded.invest,
      pending:
        lock === "pending" &&
        !!account &&
        !isDemoMode() &&
        !free &&
        (!oldHoldingsRead(account) || kinds === undefined),
    }
    // `changed` re-reads the marks.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [records, account, free, changed, lock, kinds])
}
