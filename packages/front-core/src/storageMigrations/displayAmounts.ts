/**
 * Storage migration: older builds kept amounts for display, beside or instead of base units: a
 * display copy, `amount` and `price`, on a record's token, a request's or Receive code's dollar
 * `amount`, and a SIPA deposit's decimal `amount`. Remove when no supported build older than the
 * one that writes `acct/transfers` v8, `acct/paylinks` v3, `acct/operations` v4,
 * `acct/requests` v5, `acct/receiveCodes` v2 and `acct/sipaDeposits` v6 remains.
 */
import { parseUnits } from "viem"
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

/** A stored display float at `decimals`: the precision it already had, no less. */
export function floatToAtomic(amount: unknown, decimals: number): bigint {
  if (typeof amount !== "number" || !Number.isFinite(amount)) return 0n
  const text = String(amount)
  return decimalToAtomic(/e/i.test(text) ? amount.toFixed(decimals) : text, decimals)
}

/** A stored decimal string at `decimals`; one that does not parse is zero. */
export function decimalToAtomic(amount: unknown, decimals: number): bigint {
  if (typeof amount !== "string") return 0n
  try {
    return parseUnits(amount, decimals)
  } catch {
    return 0n // the decode boundary: older builds read an unparsable amount as zero
  }
}
