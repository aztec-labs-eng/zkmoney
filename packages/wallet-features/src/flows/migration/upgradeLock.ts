import { WalletError } from "@obsidion/core/errors"
import {
  UpgradeActivity,
  memoryStore,
  movedFrom,
  parseMetadataMigrationRecord,
  type PageChainConfig,
  type RotationMarks,
  type WalletPlatform,
} from "@obsidion/front-core/headless"
import type { AccountRecordState } from "@obsidion/sdk"

export interface UpgradeLockPage {
  config: { oxideProfile: Pick<PageChainConfig["oxideProfile"], "portal"> }
  platform: { storage: Pick<WalletPlatform["storage"], "wallet" | "account"> }
}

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
const sourceReadKey = (page: UpgradeLockPage, account: string, source: string) =>
  `webwallet.retiredSourceRead.v2/${pin(page)}/${source.toLowerCase()}/${account.toLowerCase()}`
// eslint-disable-next-line no-restricted-syntax -- ZKM-1625
const changes = memoryStore(0)
const changed = () => changes.set(changes.get() + 1)
// eslint-disable-next-line no-restricted-syntax -- ZKM-1625
const checked = memoryStore<ReadonlySet<string>>(new Set())
export const upgradeLockReads = [changes.readonly, checked.readonly] as const
// eslint-disable-next-line no-restricted-syntax -- ZKM-1625
const releasing = new Map<string, { lock: UpgradeLock; saved: Promise<void> }>()
// eslint-disable-next-line no-restricted-syntax -- ZKM-1625
const acquiring = new Map<string, Promise<void>>()

export function upgradeLock(session: UpgradeLockSession, account: string): UpgradeLock {
  return followedLock(session, account, new Set())
}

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

async function unfinishedRun(page: UpgradeLockPage, account: string): Promise<boolean> {
  const prefix = `metadata-migration/${pin(page)}/`
  for (const run of await UpgradeActivity.get(page.platform.storage.account).runs()) {
    const key = run.toLowerCase()
    if (!key.startsWith(prefix) || !key.endsWith(`/${account.toLowerCase()}`)) continue

    const raw = await page.platform.storage.account.getItem(run)
    const record = raw ? parseMetadataMigrationRecord(raw) : undefined
    if (record && record.phase !== "done") return true
  }
  return false
}

export function accountCurrent(
  lock: UpgradeLock["state"],
  record: AccountRecordState | undefined,
): boolean {
  return lock === "released" || (lock === "pending" && record === "current")
}

export function markCreatedHere(page: UpgradeLockPage, account: string): void {
  if (ownLock(page, account).state !== "pending") return
  page.platform.storage.wallet.setItem(versionKey(account), pin(page))
  changed()
}

export function markNewAccountHere(page: UpgradeLockPage, account: string): void {
  if (ownLock(page, account).state !== "pending") return
  page.platform.storage.wallet.setItem(createdKey(account), pin(page))
  markCreatedHere(page, account)
}

const SETTLED = "settled"

export function retiredSourceSettled(
  session: UpgradeLockSession,
  account: string,
  source: string,
): boolean {
  return settledFor(session, account, source, new Set())
}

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

function newHere(session: UpgradeLockSession, account: string, seen: Set<string>): boolean {
  const { page } = session
  if (page.platform.storage.wallet.getItem(createdKey(account)) === pin(page)) return true
  const from = movedFrom(session.rotationMarks.view.get().records, account)
  if (from === undefined || seen.has(from)) return false
  seen.add(account.toLowerCase())
  return newHere(session, from, seen)
}

export interface L1Tip {
  number: bigint
  hash: string
}

export function retiredSourceCandidate(page: UpgradeLockPage, account: string, source: string) {
  const raw = page.platform.storage.wallet.getItem(sourceReadKey(page, account, source))
  if (raw === null || raw === SETTLED) return undefined
  const { number, hash } = JSON.parse(raw) as { number: string; hash: string }
  return { number: BigInt(number), hash }
}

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

export async function checkUpgradeLock(page: UpgradeLockPage, account: string) {
  if (await unfinishedRun(page, account)) await acquireUpgradeLock(page, account)
  checked.set(new Set([...checked.get(), account.toLowerCase()]))
}

export function upgradeLockNow(
  session: UpgradeLockSession,
  account: string | undefined,
): CheckedLock {
  if (!account) return { state: "pending", checked: true }
  const marks = session.rotationMarks.view.get()
  const read = checked.get().has(account.toLowerCase()) && marks.loaded && !marks.failed
  return { ...upgradeLock(session, account), checked: read }
}
