// File: storage/opsqlite/multi_map.ts
import { hash } from "ohash"
import { Encoder } from "msgpackr"

import type { Key, Value } from "../interfaces/common.js"
import type { AztecAsyncMultiMap } from "../interfaces/multi_map.js"
import { OPSqliteAztecMap } from "./map.js"
import { ensureBuffers } from "./utils.js"

// ========== MultiMap ==========
export class OPSqliteAztecMultiMap<K extends Key, V extends Value>
  extends OPSqliteAztecMap<K, V>
  implements AztecAsyncMultiMap<K, V>
{
  override async set(key: K, val: V): Promise<void> {
    // insert only; allow duplicates suppressed by (container,key,hash)
    const norm = this.normalizeKey(key)
    const slot = `multimap:${this.name}:slot:${norm}:${hash(val)}`
    // Pack with msgpackr (returns Uint8Array) - convert to Buffer for BLOB storage
    const packed = this.encoder.pack(val)
    const buffer = Buffer.from(packed)
    await this.db.execute(
      "INSERT OR IGNORE INTO data(container,key,keyCount,slot,value,hash) VALUES(?,?,?,?,?,?)",
      [this.container, norm, 1, slot, buffer, hash(val)],
    )
  }

  async getAll(key: K): Promise<V[]> {
    const norm = this.normalizeKey(key)
    const { rows } = await this.db.execute(
      "SELECT value FROM data WHERE container=? AND key=? AND slot LIKE ?",
      [this.container, norm, `multimap:${this.name}:slot:${norm}:%`],
    )
    return (rows as any[]).map((r) => {
      // op-sqlite returns BLOB as ArrayBuffer or Uint8Array - convert to Uint8Array for msgpackr
      const bytes =
        r.value instanceof ArrayBuffer
          ? new Uint8Array(r.value)
          : (r.value as unknown as Uint8Array)
      const unpacked = this.encoder.unpack(bytes)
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
    const { rows } = await this.db.execute(
      "SELECT value FROM data WHERE container=? AND key=? AND slot LIKE ?",
      [this.container, norm, `multimap:${this.name}:slot:${norm}:%`],
    )
    for (const r of rows as any[]) {
      // op-sqlite returns BLOB as ArrayBuffer or Uint8Array - convert to Uint8Array for msgpackr
      const bytes =
        r.value instanceof ArrayBuffer
          ? new Uint8Array(r.value)
          : (r.value as unknown as Uint8Array)
      const unpacked = this.encoder.unpack(bytes)
      // Convert any Uint8Array to Buffer (msgpackr returns Uint8Array for binary data)
      yield ensureBuffers(unpacked)
    }
  }
}
