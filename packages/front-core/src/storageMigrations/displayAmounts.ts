/**
 * Storage migration: older builds kept a display copy of each amount, `amount` and `price`, on a
 * record's token, beside `amountAtomic`. Remove when no supported build older than the one that
 * writes `acct/transfers` v8, `acct/paylinks` v3 and `acct/operations` v4 remains.
 */
import type { Database, Write } from "../engine/store/database"
import { decodeRecord, encodeRecord } from "../engine/store/persistentStore"

/** The token without the display copy; the same object when it holds none. */
export function withoutDisplayAmount<T extends object>(token: T): T {
  if (!("amount" in token) && !("price" in token)) return token
  const kept: Record<string, unknown> = { ...token }
  delete kept.amount
  delete kept.price
  return kept as T
}

/** The record without its token's display copy; the same object when it holds none. */
export function dropDisplayAmount<T extends object>(record: T): T {
  const held = "token" in record ? record.token : undefined
  if (typeof held !== "object" || held === null) return record
  const token = withoutDisplayAmount(held)
  return token === held ? record : { ...record, token }
}

/** Rewrites, in `w`, each record under `prefix` whose token holds the display copy. */
export async function dropDisplayAmounts(db: Database, w: Write, prefix: string): Promise<void> {
  for (const [key, raw] of await db.range(`${prefix}/`)) {
    const record = decodeRecord(raw) as object
    const next = dropDisplayAmount(record)
    if (next !== record) w.put(key, encodeRecord(next))
  }
}
