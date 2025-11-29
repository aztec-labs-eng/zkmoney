// File: storage/opsqlite/singleton.ts
import { open } from "@op-engineering/op-sqlite"
type SQLiteDB = ReturnType<typeof open>
import { hash } from "ohash"
import { Encoder } from "msgpackr"

import type { AztecAsyncSingleton } from "../interfaces/singleton.js"
import type { Value } from "../interfaces/common.js"
import { ensureBuffers } from "./utils.js"

// Shared encoder instance for all singletons to reduce memory overhead
const SHARED_ENCODER = new Encoder()

// ========== Singleton ==========
export class OPSqliteAztecSingleton<T extends Value> implements AztecAsyncSingleton<T> {
  #db: SQLiteDB
  #container: string
  #slot: string

  constructor(db: SQLiteDB, name: string) {
    this.#db = db
    this.#container = name
    this.#slot = `singleton:${name}`
  }

  async getAsync(): Promise<T | undefined> {
    // console.log(
    //   `[Singleton.getAsync] 🔍 Reading from container: ${this.#container}, slot: ${this.#slot}`,
    // )
    // console.log(`[Singleton.getAsync] 📊 Executing SELECT query...`)
    const { rows } = await this.#db.execute("SELECT value FROM data WHERE container=? AND slot=?", [
      this.#container,
      this.#slot,
    ])
    // console.log(`[Singleton.getAsync] ✅ Query executed, rows count: ${rows?.length ?? 0}`)

    const v = rows[0]?.value
    // console.log(`[Singleton.getAsync] 📦 Value type: ${typeof v}, is null/undefined: ${v == null}`)

    if (!v) {
      // console.log(`[Singleton.getAsync] ✅ No value found, returning undefined`)
      return undefined
    }

    // console.log(`[Singleton.getAsync] 🔄 Converting to Uint8Array...`)
    // op-sqlite returns BLOB as ArrayBuffer or Uint8Array - convert to Uint8Array for msgpackr
    const bytes = v instanceof ArrayBuffer ? new Uint8Array(v) : (v as unknown as Uint8Array)
    // console.log(`[Singleton.getAsync] 📏 Bytes length: ${bytes?.length ?? 0}`)

    // console.log(`[Singleton.getAsync] 📦 Unpacking with msgpackr...`)
    const unpacked = SHARED_ENCODER.unpack(bytes)
    // console.log(`[Singleton.getAsync] ✅ Unpacked successfully`)

    // Convert any Uint8Array to Buffer (msgpackr returns Uint8Array for binary data)
    // console.log(`[Singleton.getAsync] 🔄 Ensuring buffers...`)
    const result = ensureBuffers(unpacked)
    // console.log(`[Singleton.getAsync] ✅ Returning result`)
    return result
  }

  async set(val: T): Promise<boolean> {
    // Pack with msgpackr (returns Uint8Array) - convert to Buffer for BLOB storage
    const packed = SHARED_ENCODER.pack(val)
    const buffer = Buffer.from(packed)
    // Skip expensive hash computation for large values
    const hashValue = packed.length < 4096 ? hash(val) : "large"
    await this.#db.execute(
      "INSERT OR REPLACE INTO data(container,key,keyCount,slot,value,hash) VALUES(?,?,?,?,?,?)",
      [this.#container, this.#slot, 1, this.#slot, buffer, hashValue],
    )
    return true
  }

  async delete(): Promise<boolean> {
    await this.#db.execute("DELETE FROM data WHERE container=? AND slot=?", [
      this.#container,
      this.#slot,
    ])
    return true
  }
}
