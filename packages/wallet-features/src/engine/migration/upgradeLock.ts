/**
 * The account's upgrade lock. From an upgrade's start until the account is fully upgraded here,
 * Home shows each account at what the upgrade will land, so arrivals never count twice.
 * Released, the account is current on this version. Both are keyed to the
 * deployment the profile pins.
 */
import {
  UpgradeActivity,
  memoryStore,
  type MetadataMigrationRecord,
  type PageChainConfig,
  type WalletPlatform,
} from "@obsidion/front-core/headless"

/** What the lock reads: the deployment the profile pins, and the device's stores. */
export interface UpgradeLockPage {
  config: Pick<PageChainConfig, "oxideProfile">
  platform: { storage: Pick<WalletPlatform["storage"], "wallet" | "account"> }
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
/** Change whenever what `upgradeLockNow` returns may. */
export const upgradeLockReads = [changes.readonly, checked.readonly] as const
// Storage shows a write before it is saved: a release reads as held until it is, and a failed one stays held.
// eslint-disable-next-line no-restricted-syntax -- ZKM-1625
const releasing = new Map<string, { lock: UpgradeLock; saved: Promise<void> }>()
// A take not saved yet, which a second take waits on rather than reading it as held.
// eslint-disable-next-line no-restricted-syntax -- ZKM-1625
const acquiring = new Map<string, Promise<void>>()

export function upgradeLock(page: UpgradeLockPage, account: string): UpgradeLock {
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
  if (upgradeLock(page, account).state === "held") return Promise.resolve()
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
  const lock = upgradeLock(page, account)
  if (lock.state === "released") return Promise.resolve()
  const saved = (async () => {
    if (await unfinishedRun(page, account))
      // eslint-disable-next-line no-restricted-syntax -- ZKM-1671
      throw new Error("An upgrade run on this version is unfinished")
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

/** The account was made here, on this version: it has nothing to upgrade. A held lock stays. */
export function markCreatedHere(page: UpgradeLockPage, account: string): void {
  if (upgradeLock(page, account).state !== "pending") return
  page.platform.storage.wallet.setItem(versionKey(account), pin(page))
  changed()
}

/** A new identity made here, on this version: unlike a passkey rotation's account, it holds nothing on another rollup. */
export function markNewAccountHere(page: UpgradeLockPage, account: string): void {
  if (upgradeLock(page, account).state !== "pending") return
  page.platform.storage.wallet.setItem(createdKey(account), pin(page))
  markCreatedHere(page, account)
}

const SETTLED = "settled"

/**
 * A passkey rotation moved `from` to `to` here. Its keys, and so its accounts on other rollups,
 * stay: `to` is as current as `from`, and what was settled for `from` on them is settled for `to`.
 */
export function markRotatedHere(page: UpgradeLockPage, from: string, to: string): void {
  const storage = page.platform.storage.wallet
  if (storage.getItem(createdKey(from)) === pin(page)) return markNewAccountHere(page, to)
  if (upgradeLock(page, from).state !== "released") return
  markCreatedHere(page, to)
  const prefix = `webwallet.retiredSourceRead.v2/${pin(page)}/`
  const suffix = `/${from.toLowerCase()}`
  for (const key of storage.keys()) {
    if (!key.startsWith(prefix) || !key.endsWith(suffix)) continue
    if (storage.getItem(key) !== SETTLED) continue
    storage.setItem(`${key.slice(0, -suffix.length)}/${to.toLowerCase()}`, SETTLED)
  }
}

/**
 * A passkey rotation moved `from` to `to` here. Its keys, and so its accounts on other rollups,
 * stay: `to` is as current as `from`, and what was settled for `from` on them is settled for `to`.
 */
export function markRotatedHere(config: WebWalletConfig, from: string, to: string): void {
  if (walletStorage.getItem(createdKey(from)) === pin(config)) return markNewAccountHere(config, to)
  if (upgradeLock(config, from).state !== "released") return
  markCreatedHere(config, to)
  const prefix = `webwallet.retiredSourceRead.v2/${pin(config)}/`
  const suffix = `/${from.toLowerCase()}`
  for (const key of walletStorage.keys()) {
    if (!key.startsWith(prefix) || !key.endsWith(suffix)) continue
    if (walletStorage.getItem(key) !== SETTLED) continue
    walletStorage.setItem(`${key.slice(0, -suffix.length)}/${to.toLowerCase()}`, SETTLED)
  }
}

/**
 * Whether the account has nothing left to read on `source`, a deployment on another rollup: it is a
 * new account made here, or it is current here and `source` settled.
 */
export function retiredSourceSettled(page: UpgradeLockPage, account: string, source: string) {
  if (page.platform.storage.wallet.getItem(createdKey(account)) === pin(page)) return true
  return (
    upgradeLock(page, account).state === "released" &&
    page.platform.storage.wallet.getItem(sourceReadKey(page, account, source)) === SETTLED
  )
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
  page: UpgradeLockPage,
  account: string,
  source: string,
  read: { empty: false } | { empty: true; tip: L1Tip; priorFinal: boolean },
): void {
  const key = sourceReadKey(page, account, source)
  if (!read.empty) return page.platform.storage.wallet.removeItem(key)
  if (upgradeLock(page, account).state !== "released") return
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

/** The account's lock, and whether this page has read its saved runs yet. Without an account, nothing is locked. */
export function upgradeLockNow(page: UpgradeLockPage, account: string | undefined): CheckedLock {
  if (!account) return { state: "pending", checked: true }
  return { ...upgradeLock(page, account), checked: checked.get().has(account.toLowerCase()) }
}
