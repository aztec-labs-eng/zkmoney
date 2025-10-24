import type { Logger } from "@aztec/foundation/log"
import { SerialQueue } from "@aztec/foundation/queue"
import { hash } from "ohash"
import { pack, unpack } from "msgpackr"

import type { AztecAsyncArray } from "../interfaces/array.js"
import type { Key, Range, StoreSize, Value } from "../interfaces/common.js"
import type { AztecAsyncMap } from "../interfaces/map.js"
import type { AztecAsyncMultiMap } from "../interfaces/multi_map.js"
import type { AztecAsyncSet } from "../interfaces/set.js"
import type { AztecAsyncSingleton } from "../interfaces/singleton.js"
import type { AztecAsyncCounter } from "../interfaces/counter.js"
import type { AztecAsyncKVStore } from "../interfaces/store.js"

// We type this as any to avoid hard dependency on RN types in non-mobile builds
type OPSQLiteDB = any
type OpenFn = (name: string) => OPSQLiteDB

// Helper to normalize binary data to Uint8Array for msgpack unpacking
// OP-SQLite on iOS/Hermes can return BLOBs as ArrayBuffer, DataView, or typed array views
function toUint8ArrayMaybe(v: any): Uint8Array | null {
  if (!v) return null
  if (v instanceof Uint8Array) return v

  // ArrayBuffer
  if (v instanceof ArrayBuffer) return new Uint8Array(v)

  // DataView or any TypedArray view
  if (ArrayBuffer.isView(v) && v.buffer instanceof ArrayBuffer) {
    return new Uint8Array(v.buffer, v.byteOffset, v.byteLength)
  }

  // Hermes HostObjects sometimes expose byteLength but aren't real typed arrays
  if (typeof v === "object" && typeof v.byteLength === "number" && v.byteLength >= 0) {
    try {
      return new Uint8Array(v as ArrayBufferLike)
    } catch {
      // Ignore conversion errors
    }
  }

  return null
}

// Helper to decode hex string to Uint8Array
function fromHex(hex: string): Uint8Array {
  const len = hex.length >>> 1
  const out = new Uint8Array(len)
  for (let i = 0, j = 0; i < len; i++, j += 2) {
    out[i] = parseInt(hex.slice(j, j + 2), 16)
  }
  return out
}

// OP-SQLite adapter: wrap OP-SQLite's API to match expected interface
// Handles serialization/deserialization using msgpack (like LMDB)
// CRITICAL: OP-SQLite's execute() is ASYNC and returns a Promise!
function createOPSQLiteAdapter(opDb: any): OPSQLiteDB {
  console.log("[OP-SQLite Adapter] Creating adapter, opDb type:", typeof opDb)
  console.log("[OP-SQLite Adapter] opDb keys:", Object.keys(opDb || {}))

  // Log database path for debugging
  try {
    const dbPath = opDb.getDbPath?.()
    if (dbPath) {
      console.log("[OP-SQLite Adapter] Database path:", dbPath)
    }
  } catch (e) {
    // getDbPath might not be available in all versions
  }

  // Separate runners for exec (mutations) vs query (reads)
  const runExec = async (sql: string, params?: any[]) => {
    const par = params ?? []

    // If any param is a Uint8Array (or ArrayBuffer/DataView), use host-objects path
    const hasBlobParam = par.some(
      (p) =>
        p instanceof Uint8Array ||
        p instanceof ArrayBuffer ||
        (ArrayBuffer.isView(p) && p.buffer instanceof ArrayBuffer),
    )

    // Debug: Log which path we're taking
    if (hasBlobParam) {
      console.log(
        "[OP-SQLite Adapter] 🔍 Detected binary parameter in EXEC, using executeWithHostObjects",
      )
      console.log(
        "[OP-SQLite Adapter] 🔍 Binary param indices:",
        par.map((p, i) => (p instanceof Uint8Array ? i : null)).filter((i) => i !== null),
      )
    }

    // Use executeWithHostObjects for any binary params
    if (hasBlobParam && opDb.executeWithHostObjects) {
      console.log("[OP-SQLite Adapter] ✅ Calling executeWithHostObjects for EXEC")
      return await opDb.executeWithHostObjects(sql, par)
    }
    if (opDb.executeAsync) return await opDb.executeAsync(sql, par)
    if (opDb.execute) return await opDb.execute(sql, par)
    throw new Error("[OP-SQLite Adapter] No execute function available")
  }

  // Always prefer host-objects for SELECTs so BLOBs remain binary
  const runQuery = async (sql: string, params?: any[]) => {
    const par = params ?? []

    // CRITICAL: Use executeWithHostObjects for queries to preserve BLOB binary data
    if (opDb.executeWithHostObjects) {
      console.log(
        "[OP-SQLite Adapter] ✅ Using executeWithHostObjects for SELECT (preserves BLOBs)",
      )
      return await opDb.executeWithHostObjects(sql, par)
    }

    console.warn(
      "[OP-SQLite Adapter] ⚠️ executeWithHostObjects not available, BLOBs may be corrupted",
    )
    if (opDb.executeAsync) return await opDb.executeAsync(sql, par)
    if (opDb.execute) return await opDb.execute(sql, par)
    throw new Error("[OP-SQLite Adapter] No execute function available")
  }

  return {
    async exec(sql: string, params?: any[]) {
      try {
        console.log("[SQLite:exec]", sql.substring(0, 60))

        // Serialize the 'value' parameter (index 3) for INSERT/REPLACE/UPDATE operations
        // Format: [slot, container, key, VALUE, keyCount, hash]
        // FIX D: Pack EVERYTHING (including strings/numbers) for uniformity
        let serializedParams = params || []
        if (params && params.length > 3 && (sql.includes("INSERT") || sql.includes("UPDATE"))) {
          serializedParams = [...params]
          const valueParam = params[3]
          // Pack everything except Uint8Array (which is already packed)
          if (!(valueParam instanceof Uint8Array)) {
            const packed = pack(valueParam)
            // Keep as Uint8Array for OP-SQLite (it doesn't like Buffer)
            serializedParams[3] = packed
            console.log("[SQLite:exec] 🔄 Serialized value parameter at index 3")
            console.log("[SQLite:exec] 📊 Serialized size:", serializedParams[3].length, "bytes")
            console.log(
              "[SQLite:exec] 📊 Param types:",
              serializedParams
                .map(
                  (p, i) =>
                    `${i}:${typeof p === "object" && p !== null ? (p instanceof Uint8Array ? "Uint8Array" : p.constructor.name) : typeof p}`,
                )
                .join(", "),
            )
          }
        }

        // CRITICAL: await the async execute call!
        const result = await runExec(sql, serializedParams)

        // Check if INSERT/UPDATE/DELETE actually worked
        if (
          sql.trim().toUpperCase().startsWith("INSERT") ||
          sql.trim().toUpperCase().startsWith("UPDATE") ||
          sql.trim().toUpperCase().startsWith("DELETE")
        ) {
          const rowsAffected = result.rowsAffected ?? 0
          console.log("[SQLite:exec] 📊 rowsAffected:", rowsAffected)
          if (rowsAffected === 0 && !sql.includes("OR IGNORE")) {
            console.warn("[SQLite:exec] ⚠️ Operation had 0 rowsAffected")
            console.warn("[SQLite:exec] 🔍 Result object:", JSON.stringify(result))
            console.warn("[SQLite:exec] 🔍 SQL:", sql)
            console.warn(
              "[SQLite:exec] 🔍 Params:",
              serializedParams.map(
                (p, i) =>
                  `${i}: ${typeof p} ${p instanceof Uint8Array ? `(Uint8Array ${p.length}b)` : ""}`,
              ),
            )
          }
        }

        console.log("[SQLite:exec] ✅")
        return result
      } catch (error) {
        console.error("[SQLite:exec] ❌ Error:", error)
        console.error("[SQLite:exec] ❌ Error message:", (error as any)?.message)
        console.error("[SQLite:exec] ❌ Error stack:", (error as any)?.stack)
        console.error("[SQLite:exec] ❌ SQL:", sql.substring(0, 60))
        throw error
      }
    },
    async get(sql: string, params?: any[]) {
      try {
        console.log("[SQLite:get]", sql.substring(0, 60))

        // FIX A: Query with typeof(value) AND length(value) to know the actual SQLite type and byte length
        // This is critical for trimming fixed-capacity host buffers before unpacking
        let modifiedSql = sql
        if (sql.includes("SELECT value")) {
          // Also get true byte length so we can trim fixed-capacity host buffers
          const hasTypeof = sql.includes("typeof(value)")
          const hasLen = sql.includes("length(value)")
          let select = "SELECT value"
          if (!hasTypeof) select += ", typeof(value) AS vtype"
          if (!hasLen) select += ", length(value) AS vlen"
          modifiedSql = sql.replace("SELECT value", select)
        }

        const result = await runQuery(modifiedSql, params || [])

        // OP-SQLite v11+ uses result.rows (array-like object)
        // Try multiple access patterns to be safe
        let row = null
        if (result.rows) {
          // Try direct array access
          if (Array.isArray(result.rows)) {
            row = result.rows[0] || null
          }
          // Try _array property (common in React Native SQLite)
          else if (result.rows._array) {
            row = result.rows._array[0] || null
          }
          // Try item() method
          else if (typeof result.rows.item === "function" && result.rows.length > 0) {
            row = result.rows.item(0)
          }
          // Try length property with index access
          else if (result.rows.length > 0) {
            row = result.rows[0] || null
          }
        }

        // FIX A: Type-aware deserialization based on vtype
        if (row && row.value !== undefined && row.value !== null) {
          const vtype = row.vtype // 'blob' | 'text' | 'integer' | 'real' | 'null'

          if (vtype === "blob") {
            // BLOB: Try to unpack as msgpack
            let asU8 = toUint8ArrayMaybe(row.value)

            // CRITICAL: trim to the actual SQLite length to drop trailing garbage from host buffers
            const vlen = typeof row.vlen === "number" ? row.vlen : undefined
            if (asU8 && typeof vlen === "number" && vlen > 0 && vlen <= asU8.byteLength) {
              asU8 = asU8.subarray(0, vlen)
              console.log(
                `[SQLite:get] 🔪 Trimmed host buffer from ${row.value.byteLength}b to ${vlen}b (actual stored length)`,
              )
            }

            // FIX C: Only use HEX fallback for BLOBs
            if (!asU8) {
              console.log("[SQLite:get] ⚠️ BLOB normalization failed, trying HEX fallback")
              const hexRow = await runQuery(
                "SELECT hex(value) AS h, length(value) AS vlen FROM kv_data WHERE slot = ?",
                params || [],
              )
              let hex: string | null = null
              let hexVlen: number | null = null
              if (hexRow?.rows) {
                if (Array.isArray(hexRow.rows)) {
                  hex = hexRow.rows[0]?.h ?? null
                  hexVlen = hexRow.rows[0]?.vlen ?? null
                } else if (hexRow.rows._array) {
                  hex = hexRow.rows._array[0]?.h ?? null
                  hexVlen = hexRow.rows._array[0]?.vlen ?? null
                } else if (typeof hexRow.rows.item === "function" && hexRow.rows.length > 0) {
                  hex = hexRow.rows.item(0)?.h ?? null
                  hexVlen = hexRow.rows.item(0)?.vlen ?? null
                } else if (hexRow.rows.length > 0) {
                  hex = hexRow.rows[0]?.h ?? null
                  hexVlen = hexRow.rows[0]?.vlen ?? null
                }
              }
              if (typeof hex === "string" && hex.length) {
                // Trim hex to the exact length before decoding
                const vlen2 = typeof hexVlen === "number" ? hexVlen : undefined
                const hexTrimmed = typeof vlen2 === "number" ? hex.slice(0, vlen2 * 2) : hex
                asU8 = fromHex(hexTrimmed)
                console.log(
                  "[SQLite:get] ✅ Decoded HEX to Uint8Array, length:",
                  asU8.length,
                  vlen2 ? `(trimmed from ${hex.length / 2}b)` : "",
                )
              }
            }

            // Try to unpack, with HEX retry if it fails
            let decoded: any | undefined
            try {
              if (!asU8) throw new Error("NoBytes")

              // Optional: fast sanity check for obvious non-msgpack
              const b0 = asU8[0]
              const looksLikeJson =
                b0 === 0x7b /* '{' */ || b0 === 0x5b /* '[' */ || b0 === 0x22 /* '"' */
              if (looksLikeJson) {
                console.warn("[SQLite:get] ⚠️ BLOB looks like JSON text, not msgpack")
                throw new Error("NotMsgpack_JsonLooking")
              }

              decoded = unpack(asU8)
              console.log("[SQLite:get] ✅ Deserialized BLOB value from msgpack")
            } catch (unpackError) {
              // -> Force raw bytes via HEX and try again
              console.warn(
                "[SQLite:get] ⚠️ First unpack attempt failed, trying HEX fallback:",
                unpackError,
              )
              const hexRow = await runQuery(
                "SELECT hex(value) AS h, length(value) AS vlen FROM kv_data WHERE slot = ?",
                params || [],
              )
              let hex: string | null = null
              let hexVlen: number | null = null
              if (hexRow?.rows) {
                if (Array.isArray(hexRow.rows)) {
                  hex = hexRow.rows[0]?.h ?? null
                  hexVlen = hexRow.rows[0]?.vlen ?? null
                } else if (hexRow.rows._array) {
                  hex = hexRow.rows._array[0]?.h ?? null
                  hexVlen = hexRow.rows._array[0]?.vlen ?? null
                } else if (typeof hexRow.rows.item === "function" && hexRow.rows.length > 0) {
                  hex = hexRow.rows.item(0)?.h ?? null
                  hexVlen = hexRow.rows.item(0)?.vlen ?? null
                } else if (hexRow.rows.length > 0) {
                  hex = hexRow.rows[0]?.h ?? null
                  hexVlen = hexRow.rows[0]?.vlen ?? null
                }
              }
              if (typeof hex === "string" && hex.length) {
                // Trim hex to the exact length before decoding
                const vlen2 = typeof hexVlen === "number" ? hexVlen : undefined
                const hexTrimmed = typeof vlen2 === "number" ? hex.slice(0, vlen2 * 2) : hex
                const u8 = fromHex(hexTrimmed)
                console.log(
                  "[SQLite:get] 🔄 Got HEX bytes, length:",
                  u8.length,
                  vlen2 ? `(trimmed from ${hex.length / 2}b to ${vlen2}b)` : "",
                )
                try {
                  decoded = unpack(u8)
                  console.log("[SQLite:get] ✅ Deserialized from HEX-decoded msgpack")
                } catch (e2) {
                  console.error("[SQLite:get] ❌ HEX unpack also failed:", e2)
                  // Last-resort: it might actually be stored as TEXT – try UTF-8 -> JSON -> fallback to string
                  try {
                    const txt = new TextDecoder().decode(u8)
                    console.log(
                      "[SQLite:get] 🔄 Trying to parse as JSON from text:",
                      txt.substring(0, 100),
                    )
                    decoded =
                      txt.trim().startsWith("{") || txt.trim().startsWith("[")
                        ? JSON.parse(txt)
                        : txt
                    console.log("[SQLite:get] ✅ Recovered as JSON/text")
                  } catch (e3) {
                    console.error("[SQLite:get] ❌ All deserialization attempts failed:", e3)
                    // leave decoded undefined
                  }
                }
              }
            }

            if (decoded !== undefined) {
              row.value = decoded
            } else {
              // Failed to deserialize, return empty array as fallback
              row.value = []
              console.error("[SQLite:get] ❌ Could not deserialize BLOB, returning empty array")
            }
          } else if (vtype === "text" && typeof row.value === "string") {
            // TEXT: Try to parse as JSON if it looks like JSON
            const s = row.value.trim()
            if ((s.startsWith("{") && s.endsWith("}")) || (s.startsWith("[") && s.endsWith("]"))) {
              try {
                row.value = JSON.parse(s)
                console.log("[SQLite:get] ✅ Parsed TEXT value as JSON")
              } catch (e) {
                // Leave as plain string if JSON parse fails
                console.log("[SQLite:get] ℹ️ TEXT value is not JSON, keeping as string")
              }
            } else {
              console.log("[SQLite:get] ℹ️ TEXT value is plain string")
            }
          } else {
            // integer/real/null are already fine
            console.log("[SQLite:get] ℹ️ Value type:", vtype)
          }
        }

        console.log("[SQLite:get]", row ? "Found row" : "NULL row")
        return row
      } catch (error) {
        console.error("[SQLite:get] Error:", error, "SQL:", sql.substring(0, 60))
        return null
      }
    },
    async all(sql: string, params?: any[]) {
      try {
        console.log("[SQLite:all]", sql.substring(0, 60))

        // FIX A: Query with typeof(value) AND length(value) to know the actual SQLite type and byte length
        let modifiedSql = sql
        if (sql.includes("SELECT") && sql.includes("value")) {
          // Add typeof(value) and length(value) if needed
          modifiedSql = sql.replace(/SELECT\s+(.*?)\s+FROM/, (match, cols) => {
            let newCols = cols
            if (cols.includes("value")) {
              if (!cols.includes("typeof(value)")) newCols += ", typeof(value) AS vtype"
              if (!cols.includes("length(value)")) newCols += ", length(value) AS vlen"
            }
            return `SELECT ${newCols} FROM`
          })
        }

        const result = await runQuery(modifiedSql, params || [])

        // OP-SQLite v11+ uses result.rows (array-like object)
        let rows: any[] = []
        if (result.rows) {
          // Try direct array
          if (Array.isArray(result.rows)) {
            rows = result.rows
          }
          // Try _array property
          else if (result.rows._array) {
            rows = result.rows._array
          }
          // Try converting to array via spread
          else if (result.rows.length !== undefined) {
            rows = Array.from({ length: result.rows.length }, (_, i) =>
              typeof result.rows.item === "function" ? result.rows.item(i) : result.rows[i],
            )
          }
        }

        // FIX A: Type-aware deserialization for each row
        // With host-objects enabled on SELECTs, BLOBs should come back as proper binary
        rows = rows.map((row, idx) => {
          if (!row || row.value === undefined || row.value === null) {
            return row
          }

          const vtype = row.vtype // 'blob' | 'text' | 'integer' | 'real' | 'null'

          if (vtype === "blob") {
            // BLOB: Try to unpack as msgpack
            let asU8 = toUint8ArrayMaybe(row.value)

            // CRITICAL: trim to the actual SQLite length to drop trailing garbage from host buffers
            const vlen = typeof row.vlen === "number" ? row.vlen : undefined
            if (asU8 && typeof vlen === "number" && vlen > 0 && vlen <= asU8.byteLength) {
              asU8 = asU8.subarray(0, vlen)
            }

            if (asU8) {
              try {
                // Optional: fast sanity check for obvious non-msgpack
                const b0 = asU8[0]
                const looksLikeJson =
                  b0 === 0x7b /* '{' */ || b0 === 0x5b /* '[' */ || b0 === 0x22 /* '"' */
                if (looksLikeJson) {
                  console.warn(`[SQLite:all] ⚠️ Row ${idx}: BLOB looks like JSON text, not msgpack`)
                  // Try to decode as UTF-8 text and parse as JSON
                  try {
                    const txt = new TextDecoder().decode(asU8)
                    return { ...row, value: JSON.parse(txt) }
                  } catch (e) {
                    console.error(`[SQLite:all] Row ${idx}: Failed to parse as JSON:`, e)
                    return { ...row, value: {} }
                  }
                }

                return { ...row, value: unpack(asU8) }
              } catch (e) {
                console.error(`[SQLite:all] Row ${idx}: Failed to deserialize BLOB:`, e)
                // Return empty object/array as fallback
                return { ...row, value: {} }
              }
            } else {
              console.error(`[SQLite:all] Row ${idx}: Could not convert value to Uint8Array`)
              return { ...row, value: {} }
            }
          } else if (vtype === "text" && typeof row.value === "string") {
            // TEXT: Try to parse as JSON if it looks like JSON
            const s = row.value.trim()
            if ((s.startsWith("{") && s.endsWith("}")) || (s.startsWith("[") && s.endsWith("]"))) {
              try {
                return { ...row, value: JSON.parse(s) }
              } catch (e) {
                // Leave as plain string if JSON parse fails
              }
            }
          }
          // integer/real/null are already fine, or couldn't be decoded
          return row
        })

        console.log("[SQLite:all] Count:", rows.length, "rows")
        return rows
      } catch (error) {
        console.error("[SQLite:all] Error:", error, "SQL:", sql.substring(0, 60))
        return []
      }
    },
  }
}

// Singleton cache to prevent "one connection per database" errors
const dbCache = new Map<string, AztecSQLiteStore>()

export class AztecSQLiteStore implements AztecAsyncKVStore {
  #db: OPSQLiteDB
  #name: string
  #txQueue: SerialQueue

  constructor(db: OPSQLiteDB, name: string) {
    this.#db = db
    this.#name = name
    this.#txQueue = new SerialQueue()
    this.#txQueue.start()
  }

  static async openWith(openFn: OpenFn, _log: Logger, name?: string, ephemeral: boolean = false) {
    const dbName = ephemeral
      ? ":memory:"
      : (name ?? globalThis.crypto.getRandomValues(new Uint8Array(16)).join(""))

    // Check cache first to prevent "one connection per database" errors
    if (dbCache.has(dbName)) {
      console.log(`[SQLite] Reusing existing connection for: ${dbName}`)
      return dbCache.get(dbName)!
    }

    const rawDb = openFn(dbName)

    // Wrap OP-SQLite DB to match expected interface
    const db = createOPSQLiteAdapter(rawDb)

    const store = new AztecSQLiteStore(db, dbName)
    await store.#init()

    // Cache the store
    dbCache.set(dbName, store)

    return store
  }

  static async open(
    _log: Logger,
    name?: string,
    _ephemeral: boolean = false,
  ): Promise<AztecSQLiteStore> {
    const dbName = name ?? globalThis.crypto.getRandomValues(new Uint8Array(16)).join("")
    // runtime import to avoid bundling for non-RN targets
    let db: OPSQLiteDB
    try {
      // Note: For React Native with OP-SQLite, use the native.ts createStore instead
      // This path is for Node.js/testing environments only
      // const mod = (await import("@op-engineering/op-sqlite")) as unknown as {
      //   open: (options: { name: string }) => OPSQLiteDB
      // }
      // db = mod.open({ name: dbName })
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
    await this.#db.exec(
      `CREATE TABLE IF NOT EXISTS kv_data (
        slot TEXT PRIMARY KEY,
        container TEXT NOT NULL,
        key TEXT NOT NULL,
        value BLOB NOT NULL,
        keyCount INTEGER DEFAULT 1,
        hash TEXT
      );`,
    )
    await this.#db.exec(`CREATE INDEX IF NOT EXISTS idx_container_key ON kv_data(container, key);`)
    await this.#db.exec(
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_container_keycount ON kv_data(container, key, keyCount);`,
    )

    // Drop old unique index if it exists and recreate as non-unique
    // This allows duplicate values in arrays while MultiMap handles deduplication at app level
    try {
      await this.#db.exec(`DROP INDEX IF EXISTS idx_container_key_hash;`)
    } catch (e) {
      // Ignore errors if index doesn't exist
    }
    await this.#db.exec(
      `CREATE INDEX IF NOT EXISTS idx_container_key_hash ON kv_data(container, key, hash);`,
    )

    // Verify the index is non-unique
    try {
      const indexInfo = await this.#db.get(
        `SELECT sql FROM sqlite_master WHERE type='index' AND name='idx_container_key_hash'`,
      )
      if (indexInfo?.sql) {
        console.log("[SQLite:init] ✅ Index schema:", indexInfo.sql)
        if (indexInfo.sql.toUpperCase().includes("UNIQUE")) {
          console.error("[SQLite:init] ⚠️ WARNING: Index is still UNIQUE! This will break arrays.")
        } else {
          console.log("[SQLite:init] ✅ Index is correctly non-unique")
        }
      }
    } catch (e) {
      console.error("[SQLite:init] Failed to verify index schema:", e)
    }
  }

  openMap<K extends Key, V extends Value>(name: string): AztecAsyncMap<K, V> {
    const store = this
    return new (class implements AztecAsyncMap<K, V> {
      #container = `map:${name}`
      async getAsync(key: K): Promise<V | undefined> {
        console.log(`[SQLite:Map:getAsync] Looking for key: "${key}"`)
        const slot = this.#slot(key)
        console.log(`[SQLite:Map:getAsync] Looking for slot: "${slot}"`)
        const normalizedKey = this.#normalizeKey(key)
        console.log(
          `[SQLite:Map:getAsync] Looking for slot: "${slot}" in container: "${this.#container}" key: "${normalizedKey}"`,
        )
        const row = await store.#db.get("SELECT value FROM kv_data WHERE slot = ?", [slot])
        if (!row) {
          // Debug: Check if it exists with different slot
          const allRows = await store.#db.all(
            "SELECT slot, container, key FROM kv_data WHERE container = ? AND key = ? LIMIT 5",
            [this.#container, normalizedKey],
          )
          console.log(
            `[SQLite:Map:getAsync] ❌ NULL - Found ${allRows.length} rows with matching container+key:`,
            allRows,
          )
        } else {
          console.log(`[SQLite:Map:getAsync] ✅ Found value for slot: "${slot}"`)
        }
        return row ? (row.value as V) : undefined
      }
      async hasAsync(key: K): Promise<boolean> {
        console.log(`[SQLite:Map:hasAsync] Looking for key: "${key}"`)
        const row = await store.#db.get("SELECT 1 as x FROM kv_data WHERE slot = ?", [
          this.#slot(key),
        ])
        return !!row
      }
      async sizeAsync(): Promise<number> {
        const row = await store.#db.get("SELECT COUNT(1) as n FROM kv_data WHERE container = ?", [
          this.#container,
        ])
        return Number(row?.n ?? 0)
      }
      async set(key: K, val: V): Promise<void> {
        console.log(`[SQLite:Map:set] Writing to key: "${key}"`)

        const hashValue = hash(val as any)
        const slot = this.#slot(key)
        const normalizedKey = this.#normalizeKey(key)

        // Estimate size and warn if large (rough approximation)
        const sizeEstimate = JSON.stringify(val).length
        if (sizeEstimate > 1_000_000) {
          console.warn(
            `[SQLite:Map:set] ⚠️  Large value (${(sizeEstimate / 1024 / 1024).toFixed(2)}MB) for key: "${key}"`,
          )
        }

        console.log(
          `[SQLite:Map:set] Writing to slot: "${slot}" in container: "${this.#container}" key: "${normalizedKey}"`,
        )

        // Wrap in transaction to ensure immediate consistency
        await store.#db.exec("BEGIN")
        try {
          await store.#db.exec(
            "INSERT OR REPLACE INTO kv_data(slot, container, key, value, keyCount, hash) VALUES(?, ?, ?, ?, 1, ?)",
            [slot, this.#container, normalizedKey, val as any, hashValue],
          )
          await store.#db.exec("COMMIT")
          console.log(`[SQLite:Map:set] ✅ Successfully wrote to slot: "${slot}"`)
        } catch (e) {
          console.error(`[SQLite:Map:set] ❌ Transaction failed, rolling back:`, e)
          await store.#db.exec("ROLLBACK")
          throw e
        }
      }
      async setMany(entries: { key: K; value: V }[]): Promise<void> {
        await store.#db.exec("BEGIN")
        try {
          for (const { key, value } of entries) {
            const hashValue = hash(value as any)
            await store.#db.exec(
              "INSERT OR REPLACE INTO kv_data(slot, container, key, value, keyCount, hash) VALUES(?, ?, ?, ?, 1, ?)",
              [this.#slot(key), this.#container, this.#normalizeKey(key), value as any, hashValue],
            )
          }
          await store.#db.exec("COMMIT")
          console.log(`[SQLite:setMany] Committed ${entries.length} entries to ${this.#container}`)
        } catch (e) {
          console.error(`[SQLite:setMany] Transaction failed, rolling back:`, e)
          await store.#db.exec("ROLLBACK")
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
        await store.#db.exec("DELETE FROM kv_data WHERE slot = ?", [this.#slot(key)])
      }
      async *entriesAsync(range = {} as any): AsyncIterableIterator<[K, V]> {
        const start = range.start ? this.#normalizeKey(range.start) : ""
        const end = range.end ? this.#normalizeKey(range.end) : "\uffff"
        const order = range.reverse ? "DESC" : "ASC"
        const limit = range.limit ? `LIMIT ${Number(range.limit)}` : ""
        const where = range.reverse ? `key > ? AND key <= ?` : `key >= ? AND key < ?`
        const rows = await store.#db.all(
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
        const row = await store.#db.get(
          "SELECT value FROM kv_data WHERE container = ? AND key = ? ORDER BY keyCount DESC LIMIT 1",
          [this.#container, this.#normalizeKey(key)],
        )
        return row ? (row.value as V) : undefined
      }
      async hasAsync(key: K): Promise<boolean> {
        const row = await store.#db.get(
          "SELECT 1 as x FROM kv_data WHERE container = ? AND key = ? LIMIT 1",
          [this.#container, this.#normalizeKey(key)],
        )
        return !!row
      }
      async sizeAsync(): Promise<number> {
        const row = await store.#db.get("SELECT COUNT(1) as n FROM kv_data WHERE container = ?", [
          this.#container,
        ])
        return Number(row?.n ?? 0)
      }
      async set(key: K, val: V): Promise<void> {
        const keyStr = this.#normalizeKey(key)
        const hashValue = hash(val as any)
        // Dedup: if same value already exists for key, no-op
        const exists = await store.#db.get(
          "SELECT 1 as x FROM kv_data WHERE container = ? AND key = ? AND hash = ? LIMIT 1",
          [this.#container, keyStr, hashValue],
        )
        if (exists) return
        const row = await store.#db.get(
          "SELECT keyCount FROM kv_data WHERE container = ? AND key = ? ORDER BY keyCount DESC LIMIT 1",
          [this.#container, keyStr],
        )
        const count = Number(row?.keyCount ?? 0)
        await store.#db.exec(
          "INSERT INTO kv_data(slot, container, key, value, keyCount, hash) VALUES(?, ?, ?, ?, ?, ?)",
          [this.#slot(key, count), this.#container, keyStr, val as any, count + 1, hashValue],
        )
      }
      async setMany(entries: { key: K; value: V }[]): Promise<void> {
        await store.#db.exec("BEGIN")
        try {
          for (const { key, value } of entries) {
            await this.set(key, value)
          }
          await store.#db.exec("COMMIT")
          console.log(
            `[SQLite:MultiMap:setMany] Committed ${entries.length} entries to ${this.#container}`,
          )
        } catch (e) {
          console.error(`[SQLite:MultiMap:setMany] Transaction failed, rolling back:`, e)
          await store.#db.exec("ROLLBACK")
          throw e
        }
      }
      async setIfNotExists(key: K, val: V): Promise<boolean> {
        if (await this.hasAsync(key)) return false
        await this.set(key, val)
        return true
      }
      async delete(key: K): Promise<void> {
        await store.#db.exec("DELETE FROM kv_data WHERE container = ? AND key = ?", [
          this.#container,
          this.#normalizeKey(key),
        ])
      }
      async *getValuesAsync(key: K): AsyncIterableIterator<V> {
        const rows = await store.#db.all(
          "SELECT value FROM kv_data WHERE container = ? AND key = ? ORDER BY keyCount ASC",
          [this.#container, this.#normalizeKey(key)],
        )
        for (const r of rows) yield r.value as V
      }
      async deleteValue(key: K, val: V): Promise<void> {
        const hashValue = hash(val as any)
        await store.#db.exec("DELETE FROM kv_data WHERE container = ? AND key = ? AND hash = ?", [
          this.#container,
          this.#normalizeKey(key),
          hashValue,
        ])
      }
      async *entriesAsync(range: Range<K> = {} as any): AsyncIterableIterator<[K, V]> {
        const start = range.start ? this.#normalizeKey(range.start) : ""
        const end = range.end ? this.#normalizeKey(range.end) : "\uffff"
        const order = range.reverse ? "DESC" : "ASC"
        const limit = range.limit ? `LIMIT ${Number(range.limit)}` : ""
        const where = range.reverse ? `key > ? AND key <= ?` : `key >= ? AND key < ?`
        const rows = await store.#db.all(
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
        const row = await store.#db.get(
          "SELECT COUNT(1) as n FROM kv_data WHERE container = ? AND key = ?",
          [this.#container, name],
        )
        return Number(row?.n ?? 0)
      }
      async push(...vals: T[]): Promise<number> {
        // FIX B: Compute next index atomically inside transaction for each item
        // This prevents race conditions when multiple pushes happen concurrently
        await store.#db.exec("BEGIN")
        try {
          let finalLength = 0
          for (const val of vals) {
            // Atomically compute the next index inside the transaction
            const nextRow = await store.#db.get(
              "SELECT COALESCE(MAX(keyCount), 0) + 1 AS next FROM kv_data WHERE container = ? AND key = ?",
              [this.#container, name],
            )
            const nextIndex = Number(nextRow?.next ?? 1)

            // Use NULL for hash to avoid UNIQUE constraint collisions in arrays
            // Arrays should allow duplicate values, unlike MultiMaps
            const hashValue: any = null
            await store.#db.exec(
              "INSERT INTO kv_data(slot, container, key, value, keyCount, hash) VALUES(?, ?, ?, ?, ?, ?)",
              [this.#slot(nextIndex - 1), this.#container, name, val as any, nextIndex, hashValue],
            )
            finalLength = nextIndex
          }
          await store.#db.exec("COMMIT")
          console.log(`[SQLite:Array:push] Pushed ${vals.length} items to ${this.#container}`)
          return finalLength
        } catch (e) {
          console.error(`[SQLite:Array:push] Transaction failed, rolling back:`, e)
          await store.#db.exec("ROLLBACK")
          throw e
        }
      }
      async pop(): Promise<T | undefined> {
        const length = await this.lengthAsync()
        if (length === 0) return undefined
        const slot = this.#slot(length - 1)
        const row = await store.#db.get("SELECT value FROM kv_data WHERE slot = ?", [slot])
        await store.#db.exec("DELETE FROM kv_data WHERE slot = ?", [slot])
        return row?.value as T | undefined
      }
      async atAsync(index: number): Promise<T | undefined> {
        const length = await this.lengthAsync()
        if (index < 0) index = length + index
        const row = await store.#db.get("SELECT value FROM kv_data WHERE slot = ?", [
          this.#slot(index),
        ])
        return row?.value as T | undefined
      }
      async setAt(index: number, val: T): Promise<boolean> {
        const length = await this.lengthAsync()
        if (index < 0) index = length + index
        if (index < 0 || index >= length) return false
        // Use NULL for hash to avoid UNIQUE constraint collisions in arrays
        const hashValue: any = null
        await store.#db.exec(
          "INSERT OR REPLACE INTO kv_data(slot, container, key, value, keyCount, hash) VALUES(?, ?, ?, ?, ?, ?)",
          [this.#slot(index), this.#container, name, val as any, index + 1, hashValue],
        )
        return true
      }
      async *entriesAsync(): AsyncIterableIterator<[number, T]> {
        const rows = await store.#db.all(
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
        await store.#db.exec(
          "INSERT OR REPLACE INTO kv_data(slot, container, key, value, keyCount, hash) VALUES(?, ?, ?, ?, 1, NULL)",
          [slot(key), container, normalizeKey(key), value],
        )
      },
      async update(key: K, delta: number) {
        const row = await store.#db.get("SELECT value FROM kv_data WHERE slot = ?", [slot(key)])
        const current = Number(row?.value ?? 0)
        const next = current + delta
        if (next <= 0) {
          await store.#db.exec("DELETE FROM kv_data WHERE slot = ?", [slot(key)])
        } else {
          await this.set(key, next)
        }
      },
      async getAsync(key: K) {
        const row = await store.#db.get("SELECT value FROM kv_data WHERE slot = ?", [slot(key)])
        return Number(row?.value ?? 0)
      },
      async *keysAsync(range: Range<K>) {
        const start = range.start ? normalizeKey(range.start) : ""
        const end = range.end ? normalizeKey(range.end) : "\\uffff"
        const order = range.reverse ? "DESC" : "ASC"
        const rows = await store.#db.all(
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
        const rows = await store.#db.all(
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
      await this.#db.exec("BEGIN")
      try {
        const res = await callback()
        await this.#db.exec("COMMIT")
        return res
      } catch (e) {
        await this.#db.exec("ROLLBACK")
        throw e
      }
    })
  }

  async clear(): Promise<void> {
    await this.#db.exec("DELETE FROM kv_data")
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
  // Note: This function is kept for backward compatibility with non-RN environments
  // For React Native, use the createStore from ./native.js instead
  return AztecSQLiteStore.open(log, name, false)
}

export function openTmpStore(): Promise<AztecSQLiteStore> {
  return AztecSQLiteStore.open({} as any, undefined, true)
}
