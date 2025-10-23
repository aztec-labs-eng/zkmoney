import type { Logger } from "@aztec/foundation/log"
import { SerialQueue } from "@aztec/foundation/queue"

import type { AztecAsyncArray } from "../interfaces/array.js"
import type { Key, Range, StoreSize, Value } from "../interfaces/common.js"
import type { AztecAsyncMap } from "../interfaces/map.js"
import type { AztecAsyncMultiMap } from "../interfaces/multi_map.js"
import type { AztecAsyncSet } from "../interfaces/set.js"
import type { AztecAsyncSingleton } from "../interfaces/singleton.js"
import type { AztecAsyncCounter } from "../interfaces/counter.js"
import type { AztecAsyncKVStore } from "../interfaces/store.js"

// We type this as any to avoid hard dependency on RN types in non-mobile builds
type NitroSQLite = any
type OpenFn = (name: string) => NitroSQLite

// OP-SQLite adapter: wrap OP-SQLite's API to match expected interface
function createOPSQLiteAdapter(opDb: any): NitroSQLite {
  return {
    exec(sql: string, params?: any[]) {
      opDb.execute(sql, params || [])
    },
    get(sql: string, params?: any[]) {
      const result = opDb.execute(sql, params || [])
      return result.rows?._array?.[0] || null
    },
    all(sql: string, params?: any[]) {
      const result = opDb.execute(sql, params || [])
      return result.rows?._array || []
    },
  }
}

export class AztecSQLiteStore implements AztecAsyncKVStore {
  #db: NitroSQLite
  #name: string
  #txQueue: SerialQueue

  constructor(db: NitroSQLite, name: string) {
    this.#db = db
    this.#name = name
    this.#txQueue = new SerialQueue()
    this.#txQueue.start()
  }

  static async openWith(openFn: OpenFn, _log: Logger, name?: string, ephemeral: boolean = false) {
    const dbName = ephemeral
      ? ":memory:"
      : (name ?? globalThis.crypto.getRandomValues(new Uint8Array(16)).join(""))

    const rawDb = openFn(dbName)

    // Wrap OP-SQLite DB to match expected interface
    const db = createOPSQLiteAdapter(rawDb)

    const store = new AztecSQLiteStore(db, dbName)
    await store.#init()
    return store
  }

  static async open(
    _log: Logger,
    name?: string,
    _ephemeral: boolean = false,
  ): Promise<AztecSQLiteStore> {
    const dbName = name ?? globalThis.crypto.getRandomValues(new Uint8Array(16)).join("")
    // runtime import to avoid bundling for non-RN targets
    let db: NitroSQLite
    try {
      // const mod = (await import("react-native-nitro-sqlite")) as unknown as {
      //   open: (n: string) => NitroSQLite
      // }
      // db = mod.open(dbName)
    } catch {
      const shim = await import("./node-shim.js")
      db = (shim as any).open(dbName)
    }
    const store = new AztecSQLiteStore(db, dbName)
    await store.#init()
    return store
  }

  async #init() {
    // Single table mirroring IndexedDB schema indexes
    // slot TEXT PRIMARY KEY, container TEXT, key TEXT, value BLOB, keyCount INTEGER, hash TEXT
    this.#db.exec(
      `CREATE TABLE IF NOT EXISTS kv_data (
        slot TEXT PRIMARY KEY,
        container TEXT NOT NULL,
        key TEXT NOT NULL,
        value BLOB NOT NULL,
        keyCount INTEGER DEFAULT 1,
        hash TEXT
      );`,
    )
    this.#db.exec(`CREATE INDEX IF NOT EXISTS idx_container_key ON kv_data(container, key);`)
    this.#db.exec(
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_container_keycount ON kv_data(container, key, keyCount);`,
    )
    this.#db.exec(
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_container_key_hash ON kv_data(container, key, hash);`,
    )
  }

  openMap<K extends Key, V extends Value>(name: string): AztecAsyncMap<K, V> {
    const store = this
    return new (class implements AztecAsyncMap<K, V> {
      #container = `map:${name}`
      async getAsync(key: K): Promise<V | undefined> {
        const row = store.#db.get("SELECT value FROM kv_data WHERE slot = ?", [this.#slot(key)])
        return row ? (row.value as V) : undefined
      }
      async hasAsync(key: K): Promise<boolean> {
        const row = store.#db.get("SELECT 1 as x FROM kv_data WHERE slot = ?", [this.#slot(key)])
        return !!row
      }
      async sizeAsync(): Promise<number> {
        const row = store.#db.get("SELECT COUNT(1) as n FROM kv_data WHERE container = ?", [
          this.#container,
        ])
        return Number(row?.n ?? 0)
      }
      async set(key: K, val: V): Promise<void> {
        const hash = await import("ohash").then((m) => m.hash(val as any))
        store.#db.exec(
          "INSERT OR REPLACE INTO kv_data(slot, container, key, value, keyCount, hash) VALUES(?, ?, ?, ?, 1, ?)",
          [this.#slot(key), this.#container, this.#normalizeKey(key), val as any, hash],
        )
      }
      async setMany(entries: { key: K; value: V }[]): Promise<void> {
        store.#db.exec("BEGIN")
        try {
          for (const { key, value } of entries) {
            const hash = await import("ohash").then((m) => m.hash(value as any))
            store.#db.exec(
              "INSERT OR REPLACE INTO kv_data(slot, container, key, value, keyCount, hash) VALUES(?, ?, ?, ?, 1, ?)",
              [this.#slot(key), this.#container, this.#normalizeKey(key), value as any, hash],
            )
          }
          store.#db.exec("COMMIT")
        } catch (e) {
          store.#db.exec("ROLLBACK")
          throw e
        }
      }
      async setIfNotExists(key: K, val: V): Promise<boolean> {
        const exists = await this.hasAsync(key)
        if (exists) return false
        await this.set(key, val)
        return true
      }
      async delete(key: K): Promise<void> {
        store.#db.exec("DELETE FROM kv_data WHERE slot = ?", [this.#slot(key)])
      }
      async *entriesAsync(range = {} as any): AsyncIterableIterator<[K, V]> {
        const start = range.start ? this.#normalizeKey(range.start) : ""
        const end = range.end ? this.#normalizeKey(range.end) : "\uffff"
        const order = range.reverse ? "DESC" : "ASC"
        const limit = range.limit ? `LIMIT ${Number(range.limit)}` : ""
        const where = range.reverse ? `key > ? AND key <= ?` : `key >= ? AND key < ?`
        const rows = store.#db.all(
          `SELECT key, value FROM kv_data WHERE container = ? AND ${where} ORDER BY key ${order} ${limit}`,
          [this.#container, start, end],
        )
        for (const r of rows) {
          yield [this.#denormalizeKey(r.key), r.value] as [K, V]
        }
      }
      async *valuesAsync(range?: any): AsyncIterableIterator<V> {
        for await (const [, v] of this.entriesAsync(range)) yield v as V
      }
      async *keysAsync(range?: any): AsyncIterableIterator<K> {
        for await (const [k] of this.entriesAsync(range)) yield k as K
      }
      #normalizeKey(key: K): string {
        const arr = Array.isArray(key) ? (key as any[]) : [key]
        return arr.map((el) => (typeof el === "number" ? `n_${el}` : String(el))).join(",")
      }
      #denormalizeKey(key: string): K {
        const parts = key.split(",").map((p) => (p.startsWith("n_") ? Number(p.slice(2)) : p))
        return (parts.length > 1 ? parts : parts[0]) as K
      }
      #slot(key: K, index = 0): string {
        return `map:${name}:slot:${this.#normalizeKey(key)}:${index}`
      }
    })()
  }

  openSet<K extends Key>(name: string): AztecAsyncSet<K> {
    const map = this.openMap<K, boolean>(name)
    return {
      add: (key: K) => map.set(key, true),
      delete: (key: K) => map.delete(key),
      hasAsync: (key: K) => map.hasAsync(key),
      entriesAsync: (range?: any) => map.keysAsync(range) as any,
    }
  }

  openMultiMap<K extends Key, V extends Value>(name: string): AztecAsyncMultiMap<K, V> {
    const store = this
    return new (class implements AztecAsyncMultiMap<K, V> {
      #container = `map:${name}`
      async getAsync(key: K): Promise<V | undefined> {
        const row = store.#db.get(
          "SELECT value FROM kv_data WHERE container = ? AND key = ? ORDER BY keyCount DESC LIMIT 1",
          [this.#container, this.#normalizeKey(key)],
        )
        return row ? (row.value as V) : undefined
      }
      async hasAsync(key: K): Promise<boolean> {
        const row = store.#db.get(
          "SELECT 1 as x FROM kv_data WHERE container = ? AND key = ? LIMIT 1",
          [this.#container, this.#normalizeKey(key)],
        )
        return !!row
      }
      async sizeAsync(): Promise<number> {
        const row = store.#db.get("SELECT COUNT(1) as n FROM kv_data WHERE container = ?", [
          this.#container,
        ])
        return Number(row?.n ?? 0)
      }
      async set(key: K, val: V): Promise<void> {
        const keyStr = this.#normalizeKey(key)
        const hash = await import("ohash").then((m) => m.hash(val as any))
        // Dedup: if same value already exists for key, no-op
        const exists = store.#db.get(
          "SELECT 1 as x FROM kv_data WHERE container = ? AND key = ? AND hash = ? LIMIT 1",
          [this.#container, keyStr, hash],
        )
        if (exists) return
        const row = store.#db.get(
          "SELECT keyCount FROM kv_data WHERE container = ? AND key = ? ORDER BY keyCount DESC LIMIT 1",
          [this.#container, keyStr],
        )
        const count = Number(row?.keyCount ?? 0)
        store.#db.exec(
          "INSERT INTO kv_data(slot, container, key, value, keyCount, hash) VALUES(?, ?, ?, ?, ?, ?)",
          [this.#slot(key, count), this.#container, keyStr, val as any, count + 1, hash],
        )
      }
      async setMany(entries: { key: K; value: V }[]): Promise<void> {
        store.#db.exec("BEGIN")
        try {
          for (const { key, value } of entries) {
            await this.set(key, value)
          }
          store.#db.exec("COMMIT")
        } catch (e) {
          store.#db.exec("ROLLBACK")
          throw e
        }
      }
      async setIfNotExists(key: K, val: V): Promise<boolean> {
        if (await this.hasAsync(key)) return false
        await this.set(key, val)
        return true
      }
      async delete(key: K): Promise<void> {
        store.#db.exec("DELETE FROM kv_data WHERE container = ? AND key = ?", [
          this.#container,
          this.#normalizeKey(key),
        ])
      }
      async *getValuesAsync(key: K): AsyncIterableIterator<V> {
        const rows = store.#db.all(
          "SELECT value FROM kv_data WHERE container = ? AND key = ? ORDER BY keyCount ASC",
          [this.#container, this.#normalizeKey(key)],
        )
        for (const r of rows) yield r.value as V
      }
      async deleteValue(key: K, val: V): Promise<void> {
        const hash = await import("ohash").then((m) => m.hash(val as any))
        store.#db.exec("DELETE FROM kv_data WHERE container = ? AND key = ? AND hash = ?", [
          this.#container,
          this.#normalizeKey(key),
          hash,
        ])
      }
      async *entriesAsync(range: Range<K> = {} as any): AsyncIterableIterator<[K, V]> {
        const start = range.start ? this.#normalizeKey(range.start) : ""
        const end = range.end ? this.#normalizeKey(range.end) : "\uffff"
        const order = range.reverse ? "DESC" : "ASC"
        const limit = range.limit ? `LIMIT ${Number(range.limit)}` : ""
        const where = range.reverse ? `key > ? AND key <= ?` : `key >= ? AND key < ?`
        const rows = store.#db.all(
          `SELECT key, value FROM kv_data WHERE container = ? AND ${where} ORDER BY key ${order}, keyCount ASC ${limit}`,
          [this.#container, start, end],
        )
        for (const r of rows) {
          const parts = r.key
            .split(",")
            .map((p: string) => (p.startsWith("n_") ? Number(p.slice(2)) : p))
          const k = (parts.length > 1 ? parts : parts[0]) as K
          yield [k, r.value as V]
        }
      }
      async *valuesAsync(range?: Range<K>): AsyncIterableIterator<V> {
        for await (const [, v] of this.entriesAsync(range as any)) yield v as V
      }
      async *keysAsync(range?: Range<K>): AsyncIterableIterator<K> {
        for await (const [k] of this.entriesAsync(range as any)) yield k as K
      }
      #normalizeKey(key: K): string {
        const arr = Array.isArray(key) ? (key as any[]) : [key]
        return arr.map((el) => (typeof el === "number" ? `n_${el}` : String(el))).join(",")
      }
      #slot(key: K, index = 0): string {
        return `map:${name}:slot:${this.#normalizeKey(key)}:${index}`
      }
    })()
  }

  openArray<T extends Value>(name: string): AztecAsyncArray<T> {
    const store = this
    return new (class implements AztecAsyncArray<T> {
      #container = `array:${name}`
      async lengthAsync(): Promise<number> {
        const row = store.#db.get(
          "SELECT COUNT(1) as n FROM kv_data WHERE container = ? AND key = ?",
          [this.#container, name],
        )
        return Number(row?.n ?? 0)
      }
      async push(...vals: T[]): Promise<number> {
        let length = await this.lengthAsync()
        store.#db.exec("BEGIN")
        try {
          for (const val of vals) {
            const hash = await import("ohash").then((m) => m.hash(val as any))
            store.#db.exec(
              "INSERT INTO kv_data(slot, container, key, value, keyCount, hash) VALUES(?, ?, ?, ?, ?, ?)",
              [this.#slot(length), this.#container, name, val as any, length + 1, hash],
            )
            length += 1
          }
          store.#db.exec("COMMIT")
          return length
        } catch (e) {
          store.#db.exec("ROLLBACK")
          throw e
        }
      }
      async pop(): Promise<T | undefined> {
        const length = await this.lengthAsync()
        if (length === 0) return undefined
        const slot = this.#slot(length - 1)
        const row = store.#db.get("SELECT value FROM kv_data WHERE slot = ?", [slot])
        store.#db.exec("DELETE FROM kv_data WHERE slot = ?", [slot])
        return row?.value as T | undefined
      }
      async atAsync(index: number): Promise<T | undefined> {
        const length = await this.lengthAsync()
        if (index < 0) index = length + index
        const row = store.#db.get("SELECT value FROM kv_data WHERE slot = ?", [this.#slot(index)])
        return row?.value as T | undefined
      }
      async setAt(index: number, val: T): Promise<boolean> {
        const length = await this.lengthAsync()
        if (index < 0) index = length + index
        if (index < 0 || index >= length) return false
        const hash = await import("ohash").then((m) => m.hash(val as any))
        store.#db.exec(
          "INSERT OR REPLACE INTO kv_data(slot, container, key, value, keyCount, hash) VALUES(?, ?, ?, ?, ?, ?)",
          [this.#slot(index), this.#container, name, val as any, index + 1, hash],
        )
        return true
      }
      async *entriesAsync(): AsyncIterableIterator<[number, T]> {
        const rows = store.#db.all(
          "SELECT keyCount, value FROM kv_data WHERE container = ? AND key = ? ORDER BY keyCount ASC",
          [this.#container, name],
        )
        for (const r of rows) yield [Number(r.keyCount) - 1, r.value as T]
      }
      async *valuesAsync(): AsyncIterableIterator<T> {
        for await (const [, v] of this.entriesAsync()) yield v as T
      }
      [Symbol.asyncIterator](): AsyncIterableIterator<T> {
        return this.valuesAsync()
      }
      #slot(index: number): string {
        return `array:${name}:slot:${index}`
      }
    })()
  }

  openSingleton<T extends Value>(name: string): AztecAsyncSingleton<T> {
    const map = this.openMap<string, T>(`singleton:${name}`)
    return {
      getAsync: () => map.getAsync("value"),
      set: async (v: T) => {
        await map.set("value", v)
        return true
      },
      delete: async () => {
        await map.delete("value")
        return true
      },
    }
  }

  openCounter<K extends Key>(_name: string): AztecAsyncCounter<K> {
    // Minimal implementation using kv_data where value is the count
    const store = this
    const container = `counter:${_name}`
    const normalizeKey = (key: K) => {
      const arr = Array.isArray(key) ? (key as any[]) : [key]
      return arr.map((el) => (typeof el === "number" ? `n_${el}` : String(el))).join(",")
    }
    const slot = (key: K) => `counter:${_name}:slot:${normalizeKey(key)}`
    return {
      async set(key: K, value: number) {
        store.#db.exec(
          "INSERT OR REPLACE INTO kv_data(slot, container, key, value, keyCount, hash) VALUES(?, ?, ?, ?, 1, NULL)",
          [slot(key), container, normalizeKey(key), value],
        )
      },
      async update(key: K, delta: number) {
        const row = store.#db.get("SELECT value FROM kv_data WHERE slot = ?", [slot(key)])
        const current = Number(row?.value ?? 0)
        const next = current + delta
        if (next <= 0) {
          store.#db.exec("DELETE FROM kv_data WHERE slot = ?", [slot(key)])
        } else {
          await this.set(key, next)
        }
      },
      async getAsync(key: K) {
        const row = store.#db.get("SELECT value FROM kv_data WHERE slot = ?", [slot(key)])
        return Number(row?.value ?? 0)
      },
      async *keysAsync(range: Range<K>) {
        const start = range.start ? normalizeKey(range.start) : ""
        const end = range.end ? normalizeKey(range.end) : "\\uffff"
        const order = range.reverse ? "DESC" : "ASC"
        const rows = store.#db.all(
          `SELECT key FROM kv_data WHERE container = ? AND key >= ? AND key <= ? ORDER BY key ${order}`,
          [container, start, end],
        )
        for (const r of rows) {
          const parts = r.key
            .split(",")
            .map((p: string) => (p.startsWith("n_") ? Number(p.slice(2)) : p))
          const k = (parts.length > 1 ? parts : parts[0]) as K
          yield k
        }
      },
      async *entriesAsync(range: Range<K>) {
        const start = range.start ? normalizeKey(range.start) : ""
        const end = range.end ? normalizeKey(range.end) : "\\uffff"
        const order = range.reverse ? "DESC" : "ASC"
        const rows = store.#db.all(
          `SELECT key, value FROM kv_data WHERE container = ? AND key >= ? AND key <= ? ORDER BY key ${order}`,
          [container, start, end],
        )
        for (const r of rows) {
          const parts = r.key
            .split(",")
            .map((p: string) => (p.startsWith("n_") ? Number(p.slice(2)) : p))
          const k = (parts.length > 1 ? parts : parts[0]) as K
          yield [k, Number(r.value)] as [K, number]
        }
      },
    }
  }

  transactionAsync<T>(callback: () => Promise<T>): Promise<T> {
    // Serialize and run callback within a SQL transaction
    return this.#txQueue.put(async () => {
      this.#db.exec("BEGIN")
      try {
        const res = await callback()
        this.#db.exec("COMMIT")
        return res
      } catch (e) {
        this.#db.exec("ROLLBACK")
        throw e
      }
    })
  }

  async clear(): Promise<void> {
    this.#db.exec("DELETE FROM kv_data")
  }

  async delete(): Promise<void> {
    // No-op: database file lifecycle is app-managed; callers can drop table if desired
    await this.clear()
  }

  estimateSize(): Promise<StoreSize> {
    // SQLite doesn't expose file stats via API here; return zeros for now
    return Promise.resolve({ mappingSize: 0, physicalFileSize: 0, actualSize: 0, numItems: 0 })
  }

  close(): Promise<void> {
    return Promise.resolve()
  }

  backupTo(_dstPath: string, _compact?: boolean): Promise<void> {
    return Promise.reject(new Error("Not implemented"))
  }
}

export async function createStore(name: string, _config: any, log: Logger) {
  return AztecSQLiteStore.open(log, name, false)
}

export function openTmpStore(): Promise<AztecSQLiteStore> {
  return AztecSQLiteStore.open({} as any, undefined, true)
}
