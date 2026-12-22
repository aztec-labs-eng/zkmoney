/**
 * Storage migration: the blob older builds' `RecordStorage` kept for a store, one JSON object of
 * records by key. Remove when no storage migration under this directory carries one.
 */
import type { Write } from "../engine/store/database"
import { WalletError } from "../engine/errors"
import { encodeRecord } from "../engine/store/persistentStore"

export async function carryRecordBlob<R>(
  w: Write,
  key: string,
  store: { prefix: string; id(record: R): string },
  toRecord: (value: unknown, key: string) => R | undefined,
  unreadable: "fail" | "empty" = "fail",
): Promise<void> {
  const raw = await w.get(key)
  if (raw === undefined) return
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    parsed = undefined
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    if (unreadable === "empty") return
    throw new WalletError("unknown", `${key}: the saved records do not parse`)
  }
  for (const [at, value] of Object.entries(parsed)) {
    const record = toRecord(value, at)
    if (record !== undefined) w.put(`${store.prefix}/${store.id(record)}`, encodeRecord(record))
  }
}
