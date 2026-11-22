/**
 * The account's upgrade lock. From an upgrade's start until the account is fully upgraded here,
 * Home shows each account at what the upgrade will land, so arrivals never count twice.
 * Released, the account is current on this version. Both are keyed to the
 * deployment the profile pins, and kept in the session's `upgradeLocks` **Store**.
 */
import {
  WalletError,
  loadRecords,
  selectSourceCandidate,
  selectSourceSettled,
  selectUpgradeLock,
  type L1Tip,
  type RecordSet,
  type RetiredSourceRead,
  type UpgradeLock,
  type UpgradeLockRecord,
} from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import type { WebWalletConfig } from "../../config/env"
import { isDemoMode } from "../../dev/demoFlag"
import { useSession, type Session } from "../../session/session"

export type { L1Tip, UpgradeLock }
type CheckedLock = UpgradeLock & { checked: boolean }
/** The session a lock is read or written through. */
type Locks = Pick<Session, "page" | "upgradeLocks">

const pin = (config: WebWalletConfig) => config.oxideProfile.portal.toLowerCase()
const recordOf = (records: readonly UpgradeLockRecord[], account: string) =>
  records.find((r) => r.account === account.toLowerCase())
const saved = (own: Locks, account: string) =>
  recordOf(own.upgradeLocks.view.get().records, account)

export const upgradeLock = (own: Locks, account: string): UpgradeLock =>
  selectUpgradeLock(saved(own, account), pin(own.page.config))

/** Takes the lock before an upgrade sends anything; a lock already held keeps its figure. */
export async function acquireUpgradeLock(
  own: Locks,
  account: string,
  main?: bigint,
  savings?: bigint,
): Promise<void> {
  await own.upgradeLocks.apply(account, {
    type: "take",
    portal: pin(own.page.config),
    main,
    savings,
  })
}

/**
 * The account is fully upgraded here: the lock opens and the account is current. Refused while a
 * run this account saved on this deployment is unfinished, unless a complete check that finds
 * nothing to move or resume no longer lists its source: `listed`, asked only then, and absent
 * without one. Once `signal` ends it writes nothing, even from a write already queued.
 */
export async function releaseUpgradeLock(
  own: Locks,
  account: string,
  listed?: () => readonly string[] | undefined,
  signal?: AbortSignal,
): Promise<void> {
  if (upgradeLock(own, account).state === "released") return
  const portal = pin(own.page.config)
  const unfinished = await own.page.rollup.upgrades.unfinished(portal, account)
  signal?.throwIfAborted()
  await own.upgradeLocks.apply(
    account,
    { type: "release", portal, unfinished, listed: unfinished.length ? listed?.() : undefined },
    signal,
  )
  if (upgradeLock(own, account).state !== "released")
    throw new WalletError("migration.upgradeUnfinished")
}

/** The account was made here, on this version: it has nothing to upgrade. A held lock stays. */
export async function markCreatedHere(own: Locks, account: string): Promise<void> {
  await own.upgradeLocks.apply(account, { type: "createdHere", portal: pin(own.page.config) })
}

/** A new identity made here, on this version: unlike a passkey rotation's account, it holds nothing on another rollup. */
export async function markNewAccountHere(own: Locks, account: string): Promise<void> {
  await own.upgradeLocks.apply(account, { type: "newAccount", portal: pin(own.page.config) })
}

/**
 * Whether the account has nothing left to read on `source`, a deployment on another rollup: it is a
 * new account made here, or it is current here and `source` settled.
 */
export const retiredSourceSettled = (own: Locks, account: string, source: string) =>
  selectSourceSettled(saved(own, account), pin(own.page.config), source.toLowerCase())

/** The L1 tip that closed the account's latest empty read of `source`, while it has not settled. */
export const retiredSourceCandidate = (own: Locks, account: string, source: string) =>
  selectSourceCandidate(saved(own, account), pin(own.page.config), source.toLowerCase())

/**
 * A complete read of `source`, frozen on another rollup. `empty`: nothing left there and its history
 * in, read up to L1 block `tip`. Once the account is current here, an empty read settles the source
 * when `priorFinal`: the block that closed the previous empty read is final and still on chain, so
 * every refund that read saw is final. Otherwise it waits on `tip`; a read that finds funds starts over.
 */
export async function recordRetiredSourceRead(
  own: Locks,
  account: string,
  source: string,
  read: RetiredSourceRead,
): Promise<void> {
  const portal = pin(own.page.config)
  await own.upgradeLocks.apply(account, {
    type: "sourceRead",
    portal,
    source: source.toLowerCase(),
    read,
  })
}

/**
 * Takes the lock, with no figure, for a run on this deployment that an older build started and
 * left unfinished, once the saved locks are in, then marks the lock as read for this page. A run the
 * last release set aside takes it only once a check lists its source again: `listed`, asked only
 * while a run is unfinished. A failed read leaves it unread.
 */
export async function checkUpgradeLock(
  own: Locks,
  account: string,
  listed?: () => readonly string[] | undefined,
) {
  await loadRecords(own.upgradeLocks.view)
  const portal = pin(own.page.config)
  const unfinished = await own.page.rollup.upgrades.unfinished(portal, account)
  await own.upgradeLocks.apply(account, {
    type: "runsRead",
    portal,
    unfinished,
    listed: unfinished.length ? listed?.() : undefined,
  })
  const read = own.page.upgradeRunsRead
  read.set(new Set([...read.get(), account.toLowerCase()]))
}

/**
 * The account's lock, and whether this page has read its saved runs and the session its saved
 * locks: unloaded or failed, the lock is unread. The demo is never locked.
 */
function checkedLock(
  config: WebWalletConfig,
  { records, loaded, failed }: RecordSet<UpgradeLockRecord>,
  read: ReadonlySet<string>,
  account: string | undefined,
): CheckedLock {
  if (!account || isDemoMode()) return { state: "pending", checked: true }
  return {
    ...selectUpgradeLock(recordOf(records, account), pin(config)),
    checked: loaded && !failed && read.has(account.toLowerCase()),
  }
}

export const upgradeLockNow = (own: Locks, account: string | undefined): CheckedLock =>
  checkedLock(own.page.config, own.upgradeLocks.view.get(), own.page.upgradeRunsRead.get(), account)

export function useUpgradeLock(account: string | undefined): CheckedLock {
  const { page, upgradeLocks } = useSession()
  return checkedLock(
    page.config,
    useStore(upgradeLocks.view),
    useStore(page.upgradeRunsRead),
    account,
  )
}
