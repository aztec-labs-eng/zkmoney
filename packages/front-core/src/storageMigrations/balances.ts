/**
 * Storage migration: the balance reads older builds kept, in one `RecordStorage` blob or in
 * `acct/balances` v1, each named by its saved token row's symbol. A blob that does
 * not parse opens empty and keeps its bytes: the sync and the migration check write the reads
 * again. Remove when no supported build older than the one that writes `acct/balances` v2 remains.
 */
import type { Database, Write } from "../engine/database"
import { WalletError } from "../engine/errors"
import { decodeRecord, encodeRecord } from "../engine/persistentStore"
import { carryRecordBlob } from "./recordBlob"
import { savedTokenSymbols } from "./tokens"
import type { BalanceEntry } from "../engine/balances"

export const BALANCE_RECORDS_KEY = "@obsidion/balances/records"

const optional = (value: unknown) => (typeof value === "number" ? value : undefined)

/** A saved read whose amount parses; older builds' readers skipped any other. */
function entryOf(value: unknown): BalanceEntry | undefined {
  if (!value || typeof value !== "object") return undefined
  const r = value as Record<string, unknown>
  if (typeof r.scope !== "string" || typeof r.tokenAddress !== "string") return undefined
  let atomic: bigint
  try {
    atomic = BigInt(r.balance as string)
  } catch {
    return undefined // the decode boundary: an amount that does not parse is skipped
  }
  const updatedAt = optional(r.updatedAt)
  return {
    scope: r.scope,
    token: r.tokenAddress,
    atomic,
    anchor: optional(r.anchorBlock),
    readAt: optional(r.readAt) ?? updatedAt,
    updatedAt,
  }
}

/**
 * Version 1 carried the blob's reads. The chain gives the live balance back, but not the old-version
 * figures the rollup migration recorded once and marks read. Version 2 names each read by its
 * token's saved symbol, so a cached figure shows before the token builds; it clears nothing. The
 * blob and the token rows stay for one release.
 */
export async function migrateBalances(
  from: number | undefined,
  w: Write,
  store: { db: Database; prefix: string; id(entry: BalanceEntry): string },
): Promise<void> {
  if (from !== undefined && from !== 1)
    throw new WalletError("invariant", `balances: unknown version ${from}`)
  const symbols = await savedTokenSymbols(w, store.db)
  const named = (entry: BalanceEntry): BalanceEntry => {
    const symbol = symbols.get(entry.token.toLowerCase())
    return symbol ? { ...entry, symbol } : entry
  }
  if (from === undefined) {
    const read = (value: unknown) => {
      const entry = entryOf(value)
      return entry && named(entry)
    }
    return carryRecordBlob(w, BALANCE_RECORDS_KEY, store, read, "empty")
  }
  for (const [key, raw] of await store.db.range(`${store.prefix}/`))
    w.put(key, encodeRecord(named(decodeRecord(raw) as BalanceEntry)))
}
