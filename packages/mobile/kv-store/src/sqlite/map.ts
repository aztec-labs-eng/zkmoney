// File: src/sqlite/map.ts
import { open } from "@op-engineering/op-sqlite"
type SQLiteDB = ReturnType<typeof open>
import { hash } from "ohash"
import { Encoder } from "msgpackr"

import type { Key, Range, Value } from "../interfaces/common.js"
import type { AztecAsyncMap } from "../interfaces/map.js"
import { ensureBuffers } from "./utils.js"

// A Map backed by OP-SQLite (compatible with your AztecAsyncMap interface)
export class OPSqliteAztecMap<K extends Key, V extends Value> implements AztecAsyncMap<K, V> {
  protected db: SQLiteDB
  protected container: string
  protected name: string
  protected encoder = new Encoder()

  constructor(db: SQLiteDB, mapName: string) {
    this.db = db
    this.container = `map:${mapName}`
    this.name = mapName
  }

  // ---------- Core API (names match AztecAsyncMap) ----------

  async getAsync(key: K): Promise<V | undefined> {
    const slot = this.slot(key, 0)
    const { rows } = await this.db.execute("SELECT value FROM data WHERE container=? AND slot=?", [
      this.container,
      slot,
    ])
    const v = rows?.[0]?.value
    if (!v) return undefined
    // op-sqlite returns BLOB as ArrayBuffer or Uint8Array - convert to Uint8Array for msgpackr
    const bytes = v instanceof ArrayBuffer ? new Uint8Array(v) : (v as unknown as Uint8Array)
    const unpacked = this.encoder.unpack(bytes)
    // Convert any Uint8Array to Buffer (msgpackr returns Uint8Array for binary data)
    return ensureBuffers(unpacked)
  }

  async hasAsync(key: K): Promise<boolean> {
    const slot = this.slot(key, 0)
    const { rows } = await this.db.execute(
      "SELECT 1 AS ok FROM data WHERE container=? AND slot=? LIMIT 1",
      [this.container, slot],
    )
    return !!rows?.[0]
  }

  async sizeAsync(): Promise<number> {
    const { rows } = await this.db.execute(
      "SELECT COUNT(1) AS n FROM data WHERE container=? AND slot LIKE ?",
      [this.container, `map:${this.name}:slot:%`],
    )
    return Number(rows?.[0]?.n ?? 0)
  }

  async set(key: K, val: V): Promise<void> {
    const norm = this.normalizeKey(key)
    const slot = this.slot(key, 0)
    // Pack with msgpackr (returns Uint8Array) - convert to Buffer for BLOB storage
    const packed = this.encoder.pack(val)
    const buffer = Buffer.from(packed)
    await this.db.execute(
      "INSERT OR REPLACE INTO data(container,key,keyCount,slot,value,hash) VALUES(?,?,?,?,?,?)",
      [this.container, norm, 1, slot, buffer, hash(val)],
    )
  }

  async setMany(entries: { key: K; value: V }[]): Promise<void> {
    // simple batch; switch to transaction() if you’ve enabled it in your wrapper
    for (const { key, value } of entries) {
      await this.set(key, value)
    }
  }

  async setIfNotExists(key: K, val: V): Promise<boolean> {
    if (!(await this.hasAsync(key))) {
      await this.set(key, val)
      return true
    }
    return false
  }

  async delete(key: K): Promise<void> {
    const prefix = `map:${this.name}:slot:${this.normalizeKey(key)}:`
    await this.db.execute("DELETE FROM data WHERE container=? AND slot LIKE ?", [
      this.container,
      `${prefix}%`,
    ])
  }

  async clear(): Promise<void> {
    const prefix = `map:${this.name}:slot:`
    await this.db.execute("DELETE FROM data WHERE container=? AND slot LIKE ?", [
      this.container,
      `${prefix}%`,
    ])
  }

  // ---------- Iteration with Range { start?, end?, limit?, reverse? } ----------

  async *entriesAsync(range: Range<K> = {}): AsyncIterableIterator<[K, V]> {
    const bounds = this.buildBounds(range)
    const order = range.reverse ? "DESC" : "ASC"
    const limitSql = range.limit ? `LIMIT ${Number(range.limit)}` : ""

    const { rows } = await this.db.execute(
      `
      SELECT key, value
      FROM data
      WHERE container=?
        AND slot LIKE ?
        ${bounds.where}
      ORDER BY key ${order}
      ${limitSql}
      `,
      [this.container, `map:${this.name}:slot:%`, ...bounds.params],
    )

    for (const r of rows as any[]) {
      const k = this.denormalizeKey(String(r.key))
      // op-sqlite returns BLOB as ArrayBuffer or Uint8Array - convert to Uint8Array for msgpackr
      const bytes =
        r.value instanceof ArrayBuffer
          ? new Uint8Array(r.value)
          : (r.value as unknown as Uint8Array)
      const unpacked = this.encoder.unpack(bytes)
      // Convert any Uint8Array to Buffer (msgpackr returns Uint8Array for binary data)
      yield [k as K, ensureBuffers(unpacked) as V]
    }
  }

  async *valuesAsync(range: Range<K> = {}): AsyncIterableIterator<V> {
    for await (const [, v] of this.entriesAsync(range)) yield v
  }

  async *keysAsync(range: Range<K> = {}): AsyncIterableIterator<K> {
    for await (const [k] of this.entriesAsync(range)) yield k
  }

  // ---------- Helpers ----------

  // Range translator: uses key string ordering, like your IDB index
  private buildBounds(range: Range<K>): { where: string; params: any[] } {
    const clauses: string[] = []
    const params: any[] = []

    // if (range.start !== undefined) {
    //   clauses.push(range.reverse ? "AND key <= ?" : "AND key >= ?")
    //   params.push(this.normalizeKey(range.start as K))
    // }
    // if (range.end !== undefined) {
    //   clauses.push(range.reverse ? "AND key >= ?" : "AND key <= ?")
    //   params.push(this.normalizeKey(range.end as K))
    // }

    if (range.start !== undefined) {
      clauses.push(range.reverse ? "AND key <= ?" : "AND key >= ?") // ← Keep INCLUSIVE (>=)
      params.push(this.normalizeKey(range.start as K))
    }
    if (range.end !== undefined) {
      clauses.push(range.reverse ? "AND key > ?" : "AND key < ?") // ← Change to EXCLUSIVE (<)
      params.push(this.normalizeKey(range.end as K))
    }

    return { where: clauses.join(" "), params }
  }

  protected normalizeKey(key: K): string {
    const arr = (Array.isArray(key) ? key : [key]) as any[]
    return arr.map((el) => (typeof el === "number" ? `n_${el}` : String(el))).join(",")
  }

  protected denormalizeKey(key: string): K {
    const parts = key.split(",").map((p) => (p.startsWith("n_") ? Number(p.slice(2)) : p))
    return (parts.length > 1 ? parts : parts[0]) as any
  }

  protected slot(key: K, index: number = 0): string {
    return `map:${this.name}:slot:${this.normalizeKey(key)}:${index}`
  }
}
