/**
 * Storage migration: the upgrade lock older builds kept at the page's root, one key per mark. Remove
 * when no supported build older than the one that writes `webwallet.upgrade/locks` v1 remains.
 */
import type { Database, Write } from "../engine/store/database"
import { WalletError } from "../engine/errors"
import { encodeRecord } from "../engine/store/persistentStore"
import type { L1Tip, UpgradeLockRecord } from "../engine/account/upgradeLocks"

const LOCK = "webwallet.upgradeLock/"
const VERSION = "webwallet.version/"
const CREATED = "webwallet.createdOn/"
const SOURCE_READ = "webwallet.retiredSourceRead.v2/"

function parsed(raw: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(raw)
    return value && typeof value === "object" ? (value as Record<string, unknown>) : undefined
  } catch {
    return undefined // the decode boundary: an unreadable value carries nothing
  }
}

function amount(value: unknown): bigint | undefined {
  if (typeof value !== "string") return undefined
  try {
    return BigInt(value)
  } catch {
    return undefined // the decode boundary: an unreadable figure is no figure
  }
}

function tip(raw: string): "settled" | L1Tip | undefined {
  if (raw === "settled") return raw
  const value = parsed(raw)
  const number = amount(value?.number)
  return number !== undefined && typeof value?.hash === "string"
    ? { number, hash: value.hash }
    : undefined
}

/**
 * Version 1 carries each account's lock, version, created-here mark and retired-source reads into
 * one record. A value that does not read is dropped, so the open never fails on it. The keys stay
 * for one release.
 */
export async function migrateUpgradeLocks(
  from: number | undefined,
  w: Write,
  { db, prefix }: { db: Database; prefix: string },
): Promise<void> {
  if (from !== undefined)
    throw new WalletError("invariant", `upgradeLocks: unknown version ${from}`)
  const records = new Map<string, UpgradeLockRecord>()
  const of = (account: string) => {
    const record = records.get(account) ?? { account }
    records.set(account, record)
    return record
  }
  for (const [key, raw] of await db.range(LOCK)) {
    const lock = parsed(raw)
    if (typeof lock?.portal !== "string") continue
    of(key.slice(LOCK.length)).held = {
      portal: lock.portal,
      main: amount(lock.main),
      savings: amount(lock.savings),
    }
  }
  for (const [key, raw] of await db.range(VERSION)) of(key.slice(VERSION.length)).current = raw
  for (const [key, raw] of await db.range(CREATED)) of(key.slice(CREATED.length)).createdOn = raw
  for (const [key, raw] of await db.range(SOURCE_READ)) {
    const [portal, source, account, ...rest] = key.slice(SOURCE_READ.length).split("/")
    const read = tip(raw)
    if (!account || rest.length > 0 || read === undefined) continue
    const record = of(account)
    record.sources = { ...record.sources, [`${portal}/${source}`]: read }
  }
  for (const [account, record] of records)
    if (!account.includes("/")) w.put(`${prefix}/${account}`, encodeRecord(record))
}
