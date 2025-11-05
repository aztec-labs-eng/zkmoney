// File: storage/opsqlite/store.ts
import { open } from "@op-engineering/op-sqlite"
type SQLiteDB = ReturnType<typeof open>

// Reuse your existing interfaces so this is a drop‑in replacement
import type { AztecAsyncCounter } from "../interfaces/counter.js"
import type { Key, StoreSize, Value } from "../interfaces/common.js"
import type { AztecAsyncKVStore } from "../interfaces/store.js"
import { OPSqliteAztecMap } from "./map.js"
import { OPSqliteAztecMultiMap } from "./multi_map.js"
import { OPSqliteAztecSet } from "./set.js"
import { OPSqliteAztecArray } from "./array.js"
import { OPSqliteAztecSingleton } from "./singleton.js"

/**
 * Schema
 * data(container, key, keyCount, slot, value BLOB, hash TEXT)
 * Indexes:
 *  - by_container_key: (container, key)
 *  - by_container_key_hash: (container, key, hash)
 *  - by_container_slot: (container, slot)
 */

const CREATE_TABLE = `
CREATE TABLE IF NOT EXISTS data (
  container TEXT NOT NULL,
  key       TEXT NOT NULL,
  keyCount  INTEGER NOT NULL,
  slot      TEXT NOT NULL,
  value     BLOB,              -- store binary msgpack data directly
  hash      TEXT NOT NULL,
  PRIMARY KEY(container, slot)
) STRICT;`

const CREATE_INDEXES = [
  `CREATE INDEX IF NOT EXISTS by_container_key ON data(container, key);`,
  `CREATE INDEX IF NOT EXISTS by_container_key_hash ON data(container, key, hash);`,
  `CREATE INDEX IF NOT EXISTS by_container_slot_prefix ON data(container, slot);`,
]

export type StoredRow<V extends Value = any> = {
  container: string
  key: string
  keyCount: number
  slot: string
  value: V
  hash: string
}

export type OpenOptions = {
  /** filename without path, op‑sqlite stores in app documents dir */
  name?: string
  /** enable WAL and recommended pragmas */
  performancePragmas?: boolean
}

export class OPSqliteKVStore implements AztecAsyncKVStore {
  #db: SQLiteDB
  #name: string

  constructor(db: SQLiteDB, name = "aztec_kv.sqlite") {
    this.#db = db
    this.#name = name
  }

  static async open({ name = "aztec_kv.sqlite", performancePragmas = true }: OpenOptions = {}) {
    // console.log(`[OPSqliteKVStore] 🔧 Opening database: ${name}`)
    const db = open({ name })
    // console.log(`[OPSqliteKVStore] ✅ Database opened: ${name}`)

    if (performancePragmas) {
      // console.log(`[OPSqliteKVStore] ⚙️  Applying performance pragmas...`)
      // Best‑effort only; ignore errors on unsupported pragmas
      try {
        // console.log(`[OPSqliteKVStore]    - Setting journal_mode=WAL...`)
        await db.execute("PRAGMA journal_mode=WAL;")
        // console.log(`[OPSqliteKVStore]    - Setting synchronous=NORMAL...`)
        await db.execute("PRAGMA synchronous=NORMAL;")
        // console.log(`[OPSqliteKVStore]    - Setting foreign_keys=ON...`)
        await db.execute("PRAGMA foreign_keys=ON;")
        // console.log(`[OPSqliteKVStore]    - Setting temp_store=MEMORY...`)
        await db.execute("PRAGMA temp_store=MEMORY;")
        // console.log(`[OPSqliteKVStore] ✅ Performance pragmas applied`)
      } catch (err) {
        console.log(`[OPSqliteKVStore] ⚠️  Pragma error (ignored):`, err)
      }
    }

    // console.log(`[OPSqliteKVStore] 📋 Creating table if not exists...`)
    await db.execute(CREATE_TABLE)
    // console.log(`[OPSqliteKVStore] ✅ Table created`)

    // console.log(`[OPSqliteKVStore] 📇 Creating indexes...`)
    for (let i = 0; i < CREATE_INDEXES.length; i++) {
      // console.log(`[OPSqliteKVStore]    - Creating index ${i + 1}/${CREATE_INDEXES.length}...`)
      await db.execute(CREATE_INDEXES[i])
    }
    // console.log(`[OPSqliteKVStore] ✅ Indexes created`)

    console.log(`[OPSqliteKVStore] 🎉 Store initialization complete: ${name}`)
    return new OPSqliteKVStore(db, name)
  }

  /** Get a namespaced container (like a DB and object store pair). */
  container(name: string) {
    return new OPSqliteContainer(this.#db, name)
  }

  // Required methods for AztecAsyncKVStore
  openMap<K extends Key, V extends Value>(name: string): OPSqliteAztecMap<K, V> {
    return new OPSqliteAztecMap<K, V>(this.#db, name)
  }
  openMultiMap<K extends Key, V extends Value>(name: string): OPSqliteAztecMultiMap<K, V> {
    return new OPSqliteAztecMultiMap<K, V>(this.#db, name)
  }
  openSet<K extends Key>(name: string): OPSqliteAztecSet<K> {
    return new OPSqliteAztecSet<K>(this.#db, name)
  }
  openArray<T extends Value>(name: string): OPSqliteAztecArray<T> {
    return new OPSqliteAztecArray<T>(this.#db, name)
  }
  openSingleton<T extends Value>(name: string): OPSqliteAztecSingleton<T> {
    return new OPSqliteAztecSingleton<T>(this.#db, name)
  }
  openCounter<K extends Key>(_name: string): AztecAsyncCounter<K> {
    throw new Error("openCounter not yet implemented for OPSqlite")
  }

  // async transactionAsync<T extends Exclude<any, Promise<any>>>(
  //   callback: () => Promise<T>,
  // ): Promise<T> {
  //   // SQLite doesn't expose explicit transaction API in op-sqlite, using serial execution
  //   return callback()
  // }
  async transactionAsync<T extends Exclude<any, Promise<any>>>(
    callback: () => Promise<T>,
  ): Promise<T> {
    try {
      await this.#db.execute("BEGIN TRANSACTION;")
      const result = await callback()
      await this.#db.execute("COMMIT;")
      return result
    } catch (error) {
      await this.#db.execute("ROLLBACK;")
      throw error
    }
  }

  async clear(): Promise<void> {
    await this.#db.execute("DELETE FROM data")
  }

  async delete(): Promise<void> {
    await this.#db.execute("DROP TABLE IF EXISTS data")
  }

  async estimateSize(): Promise<StoreSize> {
    // SQLite returns page_count * page_size
    const pageCount = await this.scalar<number>("PRAGMA page_count;")
    const pageSize = await this.scalar<number>("PRAGMA page_size;")
    const physicalPath = this.#db.getDbPath?.() ?? ""
    const actualSize = pageCount * pageSize

    const { rows } = await this.#db.execute("SELECT COUNT(1) AS n FROM data;")
    const numItems = Number(rows[0]?.n ?? 0)

    return {
      mappingSize: actualSize,
      physicalFileSize: actualSize,
      actualSize,
      numItems,
      physicalPath,
    } as StoreSize & { physicalPath?: string }
  }

  async close(): Promise<void> {
    // op‑sqlite does not expose an explicit close; let the app retain a single connection
  }

  async backupTo(_dstPath: string, _compact?: boolean): Promise<void> {
    // Could be implemented by attaching a second database and copying rows
    throw new Error("backupTo not implemented in this shim")
  }

  private async scalar<T = any>(sql: string): Promise<T> {
    const { rows } = await this.#db.execute(sql)
    const key = Object.keys(rows[0] ?? {})[0]
    return rows[0]?.[key] as T
  }
}

export class OPSqliteContainer {
  protected db: SQLiteDB
  protected container: string

  constructor(db: SQLiteDB, container: string) {
    this.db = db
    this.container = container
  }
}
