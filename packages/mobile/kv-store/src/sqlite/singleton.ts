// File: storage/opsqlite/singleton.ts
import { open } from "@op-engineering/op-sqlite"
type SQLiteDB = ReturnType<typeof open>
import { hash } from "ohash"
import { Encoder } from "msgpackr"

import type { AztecAsyncSingleton } from "../interfaces/singleton.js"
import type { Value } from "../interfaces/common.js"
import { ensureBuffers } from "./utils.js"

// ========== Singleton ==========
export class OPSqliteAztecSingleton<T extends Value> implements AztecAsyncSingleton<T> {
  #db: SQLiteDB
  #container: string
  #slot: string
  #encoder = new Encoder()

  constructor(db: SQLiteDB, name: string) {
    this.#db = db
    this.#container = name
    this.#slot = `singleton:${name}`
  }

  async getAsync(): Promise<T | undefined> {
    const { rows } = await this.#db.execute("SELECT value FROM data WHERE container=? AND slot=?", [
      this.#container,
      this.#slot,
    ])
    const v = rows[0]?.value
    if (!v) return undefined
    // Decode base64 string to Buffer, then unpack with msgpackr
    const buffer = Buffer.from(v as string, "base64")
    const unpacked = this.#encoder.unpack(buffer)
    // Convert any Uint8Array to Buffer (msgpackr returns Uint8Array for binary data)
    return ensureBuffers(unpacked)
  }

  async set(val: T): Promise<boolean> {
    // Pack with msgpackr (returns Uint8Array), convert to Buffer, then encode to base64 string
    const base64Value = Buffer.from(this.#encoder.pack(val)).toString("base64")
    await this.#db.execute(
      "INSERT OR REPLACE INTO data(container,key,keyCount,slot,value,hash) VALUES(?,?,?,?,?,?)",
      [this.#container, this.#slot, 1, this.#slot, base64Value, hash(val)],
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
