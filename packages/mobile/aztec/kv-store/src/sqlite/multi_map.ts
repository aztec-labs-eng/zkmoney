// File: storage/opsqlite/multi_map.ts
import { hash } from "ohash"
import { Encoder } from "msgpackr"

import type { Key, Value } from "../interfaces/common.js"
import type { AztecAsyncMultiMap } from "../interfaces/multi_map.js"
import { OPSqliteAztecMap } from "./map.js"
import { ensureBuffers } from "./utils.js"

// Shared encoder instance (same as in map.ts)
const SHARED_ENCODER = new Encoder()

// ========== MultiMap ==========
export class OPSqliteAztecMultiMap<K extends Key, V extends Value>
  extends OPSqliteAztecMap<K, V>
  implements AztecAsyncMultiMap<K, V>
{
  override async set(key: K, val: V): Promise<void> {
    // insert only; allow duplicates suppressed by (container,key,hash)
    const norm = this.normalizeKey(key)
    const packed = SHARED_ENCODER.pack(val)
    const buffer = Buffer.from(packed)
    // Skip expensive hash computation for large values
    const hashValue = packed.length < 4096 ? hash(val) : "large"
    const slot = `multimap:${this.name}:slot:${norm}:${hashValue}`
    await this.db.execute(
      "INSERT OR IGNORE INTO data(container,key,keyCount,slot,value,hash) VALUES(?,?,?,?,?,?)",
      [this.container, norm, 1, slot, buffer, hashValue],
    )
  }

  async getAll(key: K): Promise<V[]> {
    const norm = this.normalizeKey(key)
    // Use GLOB instead of LIKE for better index usage
    const { rows } = await this.db.execute(
      "SELECT value FROM data WHERE container=? AND key=? AND slot GLOB ?",
      [this.container, norm, `multimap:${this.name}:slot:${norm}:*`],
    )
    return (rows as any[]).map((r) => {
      // op-sqlite returns BLOB as ArrayBuffer or Uint8Array - convert to Uint8Array for msgpackr
      const bytes =
        r.value instanceof ArrayBuffer
          ? new Uint8Array(r.value)
          : (r.value as unknown as Uint8Array)
      const unpacked = SHARED_ENCODER.unpack(bytes)
      // Convert any Uint8Array to Buffer (msgpackr returns Uint8Array for binary data)
      return ensureBuffers(unpacked)
    })
  }

  async deleteValue(key: K, val: V): Promise<void> {
    const norm = this.normalizeKey(key)
    const h = hash(val)
    await this.db.execute("DELETE FROM data WHERE container=? AND key=? AND hash=?", [
      this.container,
      norm,
      h,
    ])
  }

  async *getValuesAsync(key: K): AsyncIterableIterator<V> {
    const norm = this.normalizeKey(key)
    // Use GLOB instead of LIKE for better index usage
    const { rows } = await this.db.execute(
      "SELECT value FROM data WHERE container=? AND key=? AND slot GLOB ?",
      [this.container, norm, `multimap:${this.name}:slot:${norm}:*`],
    )
    for (const r of rows as any[]) {
      // op-sqlite returns BLOB as ArrayBuffer or Uint8Array - convert to Uint8Array for msgpackr
      const bytes =
        r.value instanceof ArrayBuffer
          ? new Uint8Array(r.value)
          : (r.value as unknown as Uint8Array)
      const unpacked = SHARED_ENCODER.unpack(bytes)
      // Convert any Uint8Array to Buffer (msgpackr returns Uint8Array for binary data)
      yield ensureBuffers(unpacked)
    }
  }
}
