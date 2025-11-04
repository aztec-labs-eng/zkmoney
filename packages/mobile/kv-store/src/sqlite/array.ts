// File: storage/opsqlite/array.ts
import { open } from "@op-engineering/op-sqlite"
type SQLiteDB = ReturnType<typeof open>
import { hash } from "ohash"
import { Encoder } from "msgpackr"

import type { AztecAsyncArray } from "../interfaces/array.js"
import type { Value } from "../interfaces/common.js"
import { ensureBuffers } from "./utils.js"

// ========== Array ==========
export class OPSqliteAztecArray<T extends Value> implements AztecAsyncArray<T> {
  #db: SQLiteDB
  #container: string
  #name: string
  #encoder = new Encoder()

  constructor(db: SQLiteDB, name: string) {
    this.#db = db
    this.#container = name
    this.#name = name
  }

  async lengthAsync(): Promise<number> {
    const { rows } = await this.#db.execute(
      "SELECT COUNT(1) AS n FROM data WHERE container=? AND slot LIKE ?",
      [this.#container, `array:${this.#name}:slot:%`],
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
    const unpacked = this.#encoder.unpack(bytes)
    // Convert any Uint8Array to Buffer (msgpackr returns Uint8Array for binary data)
    return ensureBuffers(unpacked)
  }

  async push(...vals: T[]): Promise<number> {
    let len = await this.lengthAsync()
    for (const val of vals) {
      const slot = this.#slot(len)
      // Pack with msgpackr (returns Uint8Array) - convert to Buffer for BLOB storage
      const packed = this.#encoder.pack(val)
      const buffer = Buffer.from(packed)
      await this.#db.execute(
        "INSERT OR REPLACE INTO data(container,key,keyCount,slot,value,hash) VALUES(?,?,?,?,?,?)",
        [this.#container, String(len), 1, slot, buffer, hash(val)],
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
    const packed = this.#encoder.pack(val)
    const buffer = Buffer.from(packed)
    await this.#db.execute(
      "INSERT OR REPLACE INTO data(container,key,keyCount,slot,value,hash) VALUES(?,?,?,?,?,?)",
      [this.#container, String(index), 1, slot, buffer, hash(val)],
    )
    return true
  }

  async clear(): Promise<void> {
    await this.#db.execute("DELETE FROM data WHERE container=? AND slot LIKE ?", [
      this.#container,
      `array:${this.#name}:slot:%`,
    ])
  }

  async *entriesAsync(): AsyncIterableIterator<[number, T]> {
    const { rows } = await this.#db.execute(
      "SELECT key, value FROM data WHERE container=? AND slot LIKE ? ORDER BY key",
      [this.#container, `array:${this.#name}:slot:%`],
    )
    for (const r of rows as any[]) {
      // op-sqlite returns BLOB as ArrayBuffer or Uint8Array - convert to Uint8Array for msgpackr
      const bytes =
        r.value instanceof ArrayBuffer
          ? new Uint8Array(r.value)
          : (r.value as unknown as Uint8Array)
      const unpacked = this.#encoder.unpack(bytes)
      // Convert any Uint8Array to Buffer (msgpackr returns Uint8Array for binary data)
      yield [Number(r.key), ensureBuffers(unpacked)]
    }
  }

  async *valuesAsync(): AsyncIterableIterator<T> {
    for await (const [, v] of this.entriesAsync()) yield v
  }

  [Symbol.asyncIterator](): AsyncIterableIterator<T> {
    return this.valuesAsync()
  }

  #slot(index: number) {
    return `array:${this.#name}:slot:${index}`
  }
}
