/**
 * Storage migration: older builds' bridge-ins, keyed by origin hash. Remove when no supported build
 * older than the one that writes `acct/bridgeIns` v2 remains.
 */
import type { BridgeInRecord } from "../core/services/crossChain/types"
import type { Database, Write } from "../engine/database"
import { WalletError } from "../engine/errors"
import { decodeRecord, encodeRecord } from "../engine/persistentStore"

/** Version 1 keyed each record by its lowercase origin hash; version 2 keys it by its `id`. */
export async function migrateBridgeIns(
  from: number | undefined,
  w: Write,
  { db, prefix }: { db: Pick<Database, "range">; prefix: string },
): Promise<void> {
  if (from === undefined) return
  if (from !== 1) throw new WalletError("invariant", `bridgeIns: unknown version ${from}`)
  for (const [key, raw] of await db.range(`${prefix}/`)) {
    const record = decodeRecord(raw) as Omit<BridgeInRecord, "id"> & { originTxHash: string }
    const id = `bridge-in:${record.originTxHash.toLowerCase()}`
    w.remove(key)
    w.put(`${prefix}/${id}`, encodeRecord({ ...record, id }))
  }
}
