// File: storage/opsqlite/array.ts
import { open } from "@op-engineering/op-sqlite"
type SQLiteDB = ReturnType<typeof open>
import { hash } from "ohash"
import { Encoder } from "msgpackr"

import type { AztecAsyncArray } from "../interfaces/array.js"
import type { Value } from "../interfaces/common.js"
import { ensureBuffers } from "./utils.js"

// Shared encoder instance for all arrays to reduce memory overhead
const SHARED_ENCODER = new Encoder()

// ========== Array ==========
export class OPSqliteAztecArray<T extends Value> implements AztecAsyncArray<T> {
  #db: SQLiteDB
  #container: string
  #name: string

  constructor(db: SQLiteDB, name: string) {
    this.#db = db
    this.#container = name
    this.#name = name
  }

  async lengthAsync(): Promise<number> {
    // Use GLOB instead of LIKE for better index usage
    const { rows } = await this.#db.execute(
      "SELECT COUNT(1) AS n FROM data WHERE container=? AND slot GLOB ?",
      [this.#container, `array:${this.#name}:slot:*`],
    )
    return Number(rows[0]?.n ?? 0)
  }

  async atAsync(index: number): Promise<T | undefined> {
    const slot = this.#slot(index)
    const { rows } = await this.#db.execute("SELECT value FROM data WHERE container=? AND slot=?", [
      this.#container,
      slot,
    ])
    const v = rows[0]?.value
    if (!v) return undefined
    // op-sqlite returns BLOB as ArrayBuffer or Uint8Array - convert to Uint8Array for msgpackr
    const bytes = v instanceof ArrayBuffer ? new Uint8Array(v) : (v as unknown as Uint8Array)
    const unpacked = SHARED_ENCODER.unpack(bytes)
    // Convert any Uint8Array to Buffer (msgpackr returns Uint8Array for binary data)
    return ensureBuffers(unpacked)
  }

  async push(...vals: T[]): Promise<number> {
    let len = await this.lengthAsync()
    for (const val of vals) {
      const slot = this.#slot(len)
      // Pack with msgpackr (returns Uint8Array) - convert to Buffer for BLOB storage
      const packed = SHARED_ENCODER.pack(val)
      const buffer = Buffer.from(packed)
      // Skip expensive hash computation for large values
      const hashValue = packed.length < 4096 ? hash(val) : "large"
      await this.#db.execute(
        "INSERT OR REPLACE INTO data(container,key,keyCount,slot,value,hash) VALUES(?,?,?,?,?,?)",
        [this.#container, String(len), 1, slot, buffer, hashValue],
      )
      len++
    }
    return len
  }

  async pop(): Promise<T | undefined> {
    const len = await this.lengthAsync()
    if (len === 0) return undefined
    const index = len - 1
    const val = await this.atAsync(index)
    const slot = this.#slot(index)
    await this.#db.execute("DELETE FROM data WHERE container=? AND slot=?", [this.#container, slot])
    return val
  }

  async setAt(index: number, val: T): Promise<boolean> {
    const slot = this.#slot(index)
    // Pack with msgpackr (returns Uint8Array) - convert to Buffer for BLOB storage
    const packed = SHARED_ENCODER.pack(val)
    const buffer = Buffer.from(packed)
    // Skip expensive hash computation for large values
    const hashValue = packed.length < 4096 ? hash(val) : "large"
    await this.#db.execute(
      "INSERT OR REPLACE INTO data(container,key,keyCount,slot,value,hash) VALUES(?,?,?,?,?,?)",
      [this.#container, String(index), 1, slot, buffer, hashValue],
    )
    return true
  }

  async clear(): Promise<void> {
    // Use GLOB instead of LIKE for better index usage
    await this.#db.execute("DELETE FROM data WHERE container=? AND slot GLOB ?", [
      this.#container,
      `array:${this.#name}:slot:*`,
    ])
  }

  async *entriesAsync(): AsyncIterableIterator<[number, T]> {
    // Use GLOB instead of LIKE for better index usage
    const { rows } = await this.#db.execute(
      "SELECT key, value FROM data WHERE container=? AND slot GLOB ? ORDER BY key",
      [this.#container, `array:${this.#name}:slot:*`],
    )
    for (const r of rows as any[]) {
      // op-sqlite returns BLOB as ArrayBuffer or Uint8Array - convert to Uint8Array for msgpackr
      const bytes =
        r.value instanceof ArrayBuffer
          ? new Uint8Array(r.value)
          : (r.value as unknown as Uint8Array)
      const unpacked = SHARED_ENCODER.unpack(bytes)
      // Convert any Uint8Array to Buffer (msgpackr returns Uint8Array for binary data)
      yield [Number(r.key), ensureBuffers(unpacked)]
    }
  }

  async *valuesAsync(): AsyncIterableIterator<T> {
    // Optimized: only select value column, don't fetch keys
    const { rows } = await this.#db.execute(
      "SELECT value FROM data WHERE container=? AND slot GLOB ? ORDER BY key",
      [this.#container, `array:${this.#name}:slot:*`],
    )
    for (const r of rows as any[]) {
      const bytes =
        r.value instanceof ArrayBuffer
          ? new Uint8Array(r.value)
          : (r.value as unknown as Uint8Array)
      const unpacked = SHARED_ENCODER.unpack(bytes)
      yield ensureBuffers(unpacked)
    }
  }

  [Symbol.asyncIterator](): AsyncIterableIterator<T> {
    return this.valuesAsync()
  }

  #slot(index: number) {
    return `array:${this.#name}:slot:${index}`
  }
}
