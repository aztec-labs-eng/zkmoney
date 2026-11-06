/**
 * Storage migration: the token rows older builds saved, read for the symbol each names: the
 * `acct/tokens` store, or before it the blob of `[address, token]` pairs. Remove when no supported
 * build older than the one that writes `acct/balances` v2 remains.
 */
import type { Database, Write } from "../engine/database"
import { decodeRecord } from "../engine/persistentStore"

export const TOKENS_STORAGE_KEY = "obsidion_tokens"
const TOKENS = "acct/tokens/"

type Row = { address: string; symbol: string }

const isRow = (t: unknown): t is Row =>
  !!t &&
  typeof t === "object" &&
  typeof (t as Row).address === "string" &&
  typeof (t as Row).symbol === "string"

/** The blob's rows; one that does not parse names nothing. */
function blobRows(raw: string | undefined): Row[] {
  if (raw === undefined) return []
  let pairs: unknown
  try {
    pairs = JSON.parse(raw)
  } catch {
    return [] // the decode boundary: an unreadable blob names nothing
  }
  return Array.isArray(pairs)
    ? pairs.flatMap((pair: unknown) =>
        Array.isArray(pair) && isRow(pair[1]) && pair[0] === pair[1].address ? [pair[1]] : [],
      )
    : []
}

/** Each saved token's symbol by lowercase address; the store's rows win over the blob's. */
export async function savedTokenSymbols(w: Write, db: Database): Promise<Map<string, string>> {
  const [version, blob] = await w.getMany(["acct/meta/tokens", TOKENS_STORAGE_KEY])
  const rows = version === undefined ? blobRows(blob) : []
  for (const [, raw] of await db.range(TOKENS)) {
    const row = decodeRecord(raw)
    if (isRow(row)) rows.push(row)
  }
  return new Map(rows.map((row) => [row.address.toLowerCase(), row.symbol]))
}
