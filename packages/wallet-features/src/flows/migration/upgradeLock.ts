/**
 * The account's upgrade lock. From an upgrade's start until the account is fully upgraded here,
 * Home shows each account at what the upgrade will land, so arrivals never count twice.
 * Released, the account is current on this version. Both are keyed to the
 * deployment the profile pins.
 */
import { WalletError } from "@obsidion/core/errors"
import {
  UpgradeActivity,
  memoryStore,
  movedFrom,
  type MetadataMigrationRecord,
  type PageChainConfig,
  type RotationMarks,
  type WalletPlatform,
} from "@obsidion/front-core/headless"
import type { AccountRecordState } from "@obsidion/sdk"

/** What the lock reads: the deployment the profile pins, and the device's stores. */
export interface UpgradeLockPage {
  config: { oxideProfile: Pick<PageChainConfig["oxideProfile"], "portal"> }
  platform: { storage: Pick<WalletPlatform["storage"], "wallet" | "account"> }
}

/**
 * What the lock reads for an account: the page's, and the session's rotation marks. A rotation's
 * account is as current as the one it left, and holds what that one settled.
 */
export interface UpgradeLockSession {
  page: UpgradeLockPage
  rotationMarks: Pick<RotationMarks, "view">
}

export type UpgradeLock =
  | { state: "pending" }
  | { state: "held"; main?: bigint; savings?: bigint }
  | { state: "released" }
export type CheckedLock = UpgradeLock & { checked: boolean }

const lockKey = (account: string) => `webwallet.upgradeLock/${account.toLowerCase()}`
const versionKey = (account: string) => `webwallet.version/${account.toLowerCase()}`
const createdKey = (account: string) => `webwallet.createdOn/${account.toLowerCase()}`
const pin = (page: UpgradeLockPage) => page.config.oxideProfile.portal.toLowerCase()
// v2: a read settled before registration commitments were scanned is read again.
const sourceReadKey = (page: UpgradeLockPage, account: string, source: string) =>
  `webwallet.retiredSourceRead.v2/${pin(page)}/${source.toLowerCase()}/${account.toLowerCase()}`
// eslint-disable-next-line no-restricted-syntax -- ZKM-1625
const changes = memoryStore(0)
const changed = () => changes.set(changes.get() + 1)
// Accounts whose saved runs were read this page, so the lock can be trusted.
// eslint-disable-next-line no-restricted-syntax -- ZKM-1625
const checked = memoryStore<ReadonlySet<string>>(new Set())
/** With the session's rotation marks, they change whenever what `upgradeLockNow` returns may. */
export const upgradeLockReads = [changes.readonly, checked.readonly] as const
// Storage shows a write before it is saved: a release reads as held until it is, and a failed one stays held.
// eslint-disable-next-line no-restricted-syntax -- ZKM-1625
const releasing = new Map<string, { lock: UpgradeLock; saved: Promise<void> }>()
// A take not saved yet, which a second take waits on rather than reading it as held.
// eslint-disable-next-line no-restricted-syntax -- ZKM-1625
const acquiring = new Map<string, Promise<void>>()

/**
 * The account's lock. A pending one is released when a rotation moved the account here from one
 * that is released.
 */
export function upgradeLock(session: UpgradeLockSession, account: string): UpgradeLock {
  return followedLock(session, account, new Set())
}

/** Each account the walk left is in `seen`, so moves that lead back end it. */
function followedLock(
  session: UpgradeLockSession,
  account: string,
  seen: Set<string>,
): UpgradeLock {
  const own = ownLock(session.page, account)
  if (own.state !== "pending") return own
  const from = movedFrom(session.rotationMarks.view.get().records, account)
  if (from === undefined || seen.has(from)) return own
  seen.add(account.toLowerCase())
  return followedLock(session, from, seen).state === "released" ? { state: "released" } : own
}

/** The lock this device saved for the account itself. */
function ownLock(page: UpgradeLockPage, account: string): UpgradeLock {
  const pending = releasing.get(account.toLowerCase())
  if (pending) return pending.lock

  const raw = page.platform.storage.wallet.getItem(lockKey(account))
  const lock = raw
    ? (JSON.parse(raw) as { portal: string; main?: string; savings?: string })
    : undefined
  if (lock?.portal === pin(page))
    return {
      state: "held",
      main: lock.main === undefined ? undefined : BigInt(lock.main),
      ...(lock.savings === undefined ? {} : { savings: BigInt(lock.savings) }),
    }
  if (page.platform.storage.wallet.getItem(versionKey(account)) === pin(page))
    return { state: "released" }
  return { state: "pending" }
}

/** Takes the lock before an upgrade sends anything; a lock already held keeps its figure. */
export function acquireUpgradeLock(
  page: UpgradeLockPage,
  account: string,
  main?: bigint,
  savings?: bigint,
): Promise<void> {
  const id = account.toLowerCase()
  const pending = acquiring.get(id)
  if (pending) return pending
  if (ownLock(page, account).state === "held") return Promise.resolve()
  const saved = page.platform.storage.wallet
    .commitItem(
      lockKey(account),
      JSON.stringify({ portal: pin(page), main: main?.toString(), savings: savings?.toString() }),
    )
    .finally(() => {
      acquiring.delete(id)
      changed()
    })
  acquiring.set(id, saved)
  return saved
}

/**
 * The account is fully upgraded here: the lock opens and the account is current. Refused while a
 * run this account saved on this deployment is unfinished, even one whose source is out of reach.
 */
export function releaseUpgradeLock(page: UpgradeLockPage, account: string): Promise<void> {
  const id = account.toLowerCase()
  const pending = releasing.get(id)
  if (pending) return pending.saved
  const lock = ownLock(page, account)
  if (lock.state === "released") return Promise.resolve()
  const saved = (async () => {
    if (await unfinishedRun(page, account))
      throw new WalletError(
        "migration.runUnfinished",
        "An upgrade run on this version is unfinished",
      )
    await page.platform.storage.wallet.commitTransaction([
      [lockKey(account), null],
      [versionKey(account), pin(page)],
    ])
  })().finally(() => {
    releasing.delete(id)
    changed()
  })
  releasing.set(id, { lock, saved })
  return saved
}

/** A run of the account's on this deployment that has not reached `done`, read from its saved runs. */
async function unfinishedRun(page: UpgradeLockPage, account: string): Promise<boolean> {
  const prefix = `metadata-migration/${pin(page)}/`
  for (const run of await UpgradeActivity.get(page.platform.storage.account).runs()) {
    const key = run.toLowerCase()
    if (!key.startsWith(prefix) || !key.endsWith(`/${account.toLowerCase()}`)) continue

    const raw = await page.platform.storage.account.getItem(run)
    const record = raw ? (JSON.parse(raw) as MetadataMigrationRecord) : undefined
    if (record && record.phase !== "done") return true
  }
  return false
}

/**
 * Whether the account is current on this version: its lock was released in this browser, or no lock
 * is held and its L1 metadata record names it here. The record stands in for a browser that never
 * saw the upgrade finish, so an old version this browser cannot read does not hold the account's
 * actions. A held lock is an upgrade running here, and it still holds them.
 */
export function accountCurrent(
  lock: UpgradeLock["state"],
  record: AccountRecordState | undefined,
): boolean {
  return lock === "released" || (lock === "pending" && record === "current")
}

/** The account was made here, on this version: it has nothing to upgrade. A held lock stays. */
export function markCreatedHere(page: UpgradeLockPage, account: string): void {
  if (ownLock(page, account).state !== "pending") return
  page.platform.storage.wallet.setItem(versionKey(account), pin(page))
  changed()
}

/** A new identity made here, on this version: unlike a passkey rotation's account, it holds nothing on another rollup. */
export function markNewAccountHere(page: UpgradeLockPage, account: string): void {
  if (ownLock(page, account).state !== "pending") return
  page.platform.storage.wallet.setItem(createdKey(account), pin(page))
  markCreatedHere(page, account)
}

const SETTLED = "settled"

/**
 * Whether the account has nothing left to read on `source`, a deployment on another rollup: it is a
 * new account made here, or it is current here and `source` settled for it or for the account a
 * rotation moved it from.
 */
export function retiredSourceSettled(
  session: UpgradeLockSession,
  account: string,
  source: string,
): boolean {
  return settledFor(session, account, source, new Set())
}

/** Each account the walk left is in `seen`, so moves that lead back end it. */
function settledFor(
  session: UpgradeLockSession,
  account: string,
  source: string,
  seen: Set<string>,
): boolean {
  const { page } = session
  if (newHere(session, account, new Set())) return true
  if (upgradeLock(session, account).state !== "released") return false
  if (page.platform.storage.wallet.getItem(sourceReadKey(page, account, source)) === SETTLED)
    return true
  const from = movedFrom(session.rotationMarks.view.get().records, account)
  if (from === undefined || seen.has(from)) return false
  seen.add(account.toLowerCase())
  return settledFor(session, from, source, seen)
}

/** The account, or one a rotation moved it from, is a new account made here. */
function newHere(session: UpgradeLockSession, account: string, seen: Set<string>): boolean {
  const { page } = session
  if (page.platform.storage.wallet.getItem(createdKey(account)) === pin(page)) return true
  const from = movedFrom(session.rotationMarks.view.get().records, account)
  if (from === undefined || seen.has(from)) return false
  seen.add(account.toLowerCase())
  return newHere(session, from, seen)
}

/** An L1 block, by number and hash. */
export interface L1Tip {
  number: bigint
  hash: string
}

/** The L1 tip that closed the account's latest empty read of `source`, while it has not settled. */
export function retiredSourceCandidate(page: UpgradeLockPage, account: string, source: string) {
  const raw = page.platform.storage.wallet.getItem(sourceReadKey(page, account, source))
  if (raw === null || raw === SETTLED) return undefined
  const { number, hash } = JSON.parse(raw) as { number: string; hash: string }
  return { number: BigInt(number), hash }
}

/**
 * A complete read of `source`, frozen on another rollup. `empty`: nothing left there and its history
 * in, read up to L1 block `tip`. Once the account is current here, an empty read settles the source
 * when `priorFinal`: the block that closed the previous empty read is final and still on chain, so
 * every refund that read saw is final. Otherwise it waits on `tip`; a read that finds funds starts over.
 */
export function recordRetiredSourceRead(
  session: UpgradeLockSession,
  account: string,
  source: string,
  read: { empty: false } | { empty: true; tip: L1Tip; priorFinal: boolean },
): void {
  const { page } = session
  const key = sourceReadKey(page, account, source)
  if (!read.empty) return page.platform.storage.wallet.removeItem(key)
  if (upgradeLock(session, account).state !== "released") return
  const held = page.platform.storage.wallet.getItem(key)
  if (held === SETTLED) return
  if (held !== null && read.priorFinal) return page.platform.storage.wallet.setItem(key, SETTLED)
  page.platform.storage.wallet.setItem(
    key,
    JSON.stringify({ number: read.tip.number.toString(), hash: read.tip.hash }),
  )
}

/**
 * Takes the lock, with no figure, for a run on this deployment that an older build started and
 * left unfinished, then marks the lock as read for this page. A failed read leaves it unread.
 */
export async function checkUpgradeLock(page: UpgradeLockPage, account: string) {
  if (await unfinishedRun(page, account)) await acquireUpgradeLock(page, account)
  checked.set(new Set([...checked.get(), account.toLowerCase()]))
}

/**
 * The account's lock, and whether this page has read its saved runs and the session's rotation
 * marks yet. Without an account, nothing is locked.
 */
export function upgradeLockNow(
  session: UpgradeLockSession,
  account: string | undefined,
): CheckedLock {
  if (!account) return { state: "pending", checked: true }
  const marks = session.rotationMarks.view.get()
  const read = checked.get().has(account.toLowerCase()) && marks.loaded && !marks.failed
  return { ...upgradeLock(session, account), checked: read }
}
